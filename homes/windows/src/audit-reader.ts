import {drainAuditExport} from './audit-export.js';
// Writable reports failures to both the write callback and the error event.
 // Keep the latter handled so a broken pipe does not bypass key/owned buffer cleanup.
process.stdout.on('error',()=>{});
const writeOutput=(value:Buffer|string)=>new Promise<void>((yes,no)=>{
 const failure=()=>no(Error('AUDIT_OUTPUT_FAILED'));
 try{process.stdout.write(value,error=>error?failure():yes());}catch{failure();}
});
/** Portable trusted terminal reader. Keys are never command-line arguments or saved. */
async function main(){if(process.argv.length!==3||!process.stdin.isTTY)throw Error('Usage: node audit-reader.cjs <archive>; enter the separate recovery key directly in this terminal.');
 process.stderr.write('Recovery key (hidden; 64 hexadecimal characters): ');process.stdin.setRawMode(true);process.stdin.resume();
 const key=await new Promise<Buffer>((yes,no)=>{let text='';const finish=(error?:Error)=>{process.stdin.off('data',input);process.stdin.setRawMode(false);process.stdin.pause();process.stderr.write('\n');if(error){text='';no(error);return;}const bytes=Buffer.from(text,'hex');text='';yes(bytes);};const input=(b:Buffer)=>{for(const c of b.toString()){if(c==='\u0003'){finish(Error('READ_CANCELLED'));return;}if(c==='\r'||c==='\n'){if(!/^[a-fA-F0-9]{64}$/.test(text)){finish(Error('INVALID_RECOVERY_KEY'));return;}finish();return;}if(c==='\u007f'||c==='\b')text=text.slice(0,-1);else if(/^[a-fA-F0-9]$/.test(c)&&text.length<64)text+=c;else{finish(Error('INVALID_RECOVERY_KEY'));return;}}};process.stdin.on('data',input);});
 try{let current='';await drainAuditExport(process.argv[2]!,key,async(file,chunk)=>{if(file!==current){await writeOutput('\n--- '+file+' ---\n');current=file;}await writeOutput(chunk);});}finally{key.fill(0);}
}
main().catch(error=>{process.stderr.write(error instanceof Error&&error.message==='AUDIT_OUTPUT_FAILED'
 ? 'Authenticated archive output could not be completed. No trust, permissions or application data were imported.\n'
 : 'Archive could not be read or authenticated. No trust, permissions or application data were imported.\n');process.exitCode=1;});
