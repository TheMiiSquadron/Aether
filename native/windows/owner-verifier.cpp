// Desktop Windows Hello boundary. Inputs/outputs contain binding metadata, never a PIN.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <tlhelp32.h>
#include <userconsentverifierinterop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Security.Credentials.UI.h>
#include <string>
#include <vector>
#include <thread>
#include <atomic>
#include <cstdio>
#pragma comment(lib,"windowsapp.lib")
#pragma comment(lib,"advapi32.lib")
#pragma comment(lib,"user32.lib")
using namespace winrt;
using namespace Windows::Security::Credentials::UI;
static std::wstring sid() {
 HANDLE token=nullptr; if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token))throw hresult_error(E_ACCESSDENIED);
 DWORD n=0; GetTokenInformation(token,TokenUser,nullptr,0,&n); std::vector<BYTE> b(n);
 if(!GetTokenInformation(token,TokenUser,b.data(),n,&n)){CloseHandle(token);throw hresult_error(E_ACCESSDENIED);}
 CloseHandle(token); LPWSTR s=nullptr; if(!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(b.data())->User.Sid,&s))throw hresult_error(E_ACCESSDENIED);
 std::wstring value(s);LocalFree(s);return value;
}
static DWORD parent() {
 HANDLE s=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0); PROCESSENTRY32W e{};e.dwSize=sizeof(e);DWORD p=0;
 if(Process32FirstW(s,&e))do{if(e.th32ProcessID==GetCurrentProcessId()){p=e.th32ParentProcessID;break;}}while(Process32NextW(s,&e));CloseHandle(s);return p;
}
static std::string line(){std::string s;DWORD n;char c;while(ReadFile(GetStdHandle(STD_INPUT_HANDLE),&c,1,&n,nullptr)&&n){if(c=='\n')return s;if(s.size()>=1024)throw hresult_error(E_INVALIDARG);s+=c;}throw hresult_error(E_ABORT);}
static bool hex(const std::string& s){if(s.size()!=64)return false;for(char c:s)if(!((c>='a'&&c<='f')||(c>='0'&&c<='9')))return false;return true;}
int wmain(int argc,wchar_t**argv){
 try{
  init_apartment(apartment_type::multi_threaded);
  if(argc==2&&wcscmp(argv[1],L"owner")==0){wprintf(L"%ls\n",sid().c_str());return 0;}
  if(argc==2&&wcscmp(argv[1],L"local-path")==0){auto path=line();if(path.size()<3||path[1]!=':'||path[2]!='\\')return 3;std::wstring drive(path.begin(),path.begin()+3);return GetDriveTypeW(drive.c_str())==DRIVE_FIXED?0:3;}
  if(argc==2&&wcscmp(argv[1],L"show-recovery-key")==0){
   const auto owner=line(),key=line();if(owner.empty()||owner.find_first_not_of("0123456789")!=std::string::npos||!hex(key))return 2;
   HWND hwnd=reinterpret_cast<HWND>(static_cast<uintptr_t>(std::stoull(owner)));DWORD pid=0;GetWindowThreadProcessId(hwnd,&pid);
   if(!IsWindow(hwnd)||pid!=parent()||GetForegroundWindow()!=hwnd)return 3;
   std::wstring text=L"Keep this audit recovery key separately from the archive. Aether will not save it. Losing it makes the archive unreadable.\n\n"+std::wstring(key.begin(),key.end())+L"\n\nRecord the key securely, then choose OK to create the encrypted export. Cancel leaves audit history unchanged. You may use Ctrl+C to copy this dialog yourself.";
   const int result=MessageBoxW(hwnd,text.c_str(),L"Aether audit recovery key",MB_OKCANCEL|MB_ICONWARNING|MB_DEFBUTTON2);
   SecureZeroMemory(text.data(),text.size()*sizeof(wchar_t));puts(result==IDOK?"KEY_ACKNOWLEDGED":"CANCELLED");return 0;
  }
  if(argc!=2||wcscmp(argv[1],L"verify"))return 2;
  const auto hwndText=line(),expected=line(),binding=line(),purpose=line();
  if(hwndText.empty()||hwndText.find_first_not_of("0123456789")!=std::string::npos||!hex(binding)||(purpose!="enroll"&&purpose!="maintenance"&&purpose!="revoke"&&purpose!="resume"&&purpose!="audit-removal"&&purpose!="profile-activation"))return 2;
  HWND hwnd=reinterpret_cast<HWND>(static_cast<uintptr_t>(std::stoull(hwndText)));DWORD pid=0;GetWindowThreadProcessId(hwnd,&pid);
  if(!IsWindow(hwnd)||pid!=parent()||GetForegroundWindow()!=hwnd)return 3;
  std::wstring expectedWide(expected.begin(),expected.end());if(sid()!=expectedWide){puts("{\"result\":\"unauthorized-owner\"}");return 0;}
  const auto availability=UserConsentVerifier::CheckAvailabilityAsync().get();
  if(availability!=UserConsentVerifierAvailability::Available){puts("{\"result\":\"unavailable\"}");return 0;}
  auto factory=get_activation_factory<UserConsentVerifier,IUserConsentVerifierInterop>();
  Windows::Foundation::IAsyncOperation<UserConsentVerificationResult> operation{nullptr};
  const wchar_t* label=purpose=="profile-activation"?L"activate security profile 3; preserve identities and transport keys; keep restrictions in force":purpose=="enroll"?L"fresh local enrollment":purpose=="maintenance"?L"enrollment journal maintenance":purpose=="revoke"?L"permanently revoke local trust":purpose=="resume"?L"lift local safety restrictions":L"remove exact verified exported audit history";
  auto text=L"Aether: "+std::wstring(label)+L"\nRequest "+std::wstring(binding.begin(),binding.begin()+12);
  const hstring message(text);
  check_hresult(factory->RequestVerificationForWindowAsync(hwnd,static_cast<HSTRING>(get_abi(message)),guid_of<decltype(operation)>(),put_abi(operation)));
  auto cancelled=std::make_shared<std::atomic<bool>>(false);
  // EOF means the trusted parent disconnected; no verification result may then grant trust.
  std::thread([cancelled](){DWORD n;char c;ReadFile(GetStdHandle(STD_INPUT_HANDLE),&c,1,&n,nullptr);cancelled->store(true);}).detach();
  const auto started=GetTickCount64();
  while(operation.Status()==Windows::Foundation::AsyncStatus::Started){
   if(cancelled->load()||GetTickCount64()-started>=120000){operation.Cancel();puts("{\"result\":\"cancelled-or-timeout\"}");return 0;}Sleep(20);
  }
  auto result=operation.GetResults();
  if(cancelled->load()||sid()!=expectedWide)return 4;
  if(result==UserConsentVerificationResult::Verified)printf("{\"result\":\"verified\",\"binding\":\"%s\"}\n",binding.c_str());
  else printf("{\"result\":\"rejected\",\"status\":%d}\n",static_cast<int>(result));
  return 0;
 }catch(const hresult_error& e){fprintf(stderr,"HELLO_UNAVAILABLE:%08lx\n",static_cast<unsigned long>(e.code().value));return 2;}
 catch(...){fputs("HELLO_INVALID_REQUEST\n",stderr);return 2;}
}
