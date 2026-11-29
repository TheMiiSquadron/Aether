// Await the bridge result on the host. A page-side Promise must not be a truthy poll value.
export async function waitForStatus(page,state,timeout=15000){
 const deadline=Date.now()+timeout;let view;
 do{view=await page.evaluate(()=>window.aether.status());if(view.state===state)return view;await new Promise(r=>setTimeout(r,100));}while(Date.now()<deadline);
 throw Error('Expected '+state+'; observed '+view?.state+': '+view?.message);
}
