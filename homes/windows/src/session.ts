import {nonce,SESSION,fault} from './trust.js';
/** Connection-bound session lifetime only. Credentials and operation Authority are checked separately. */
export class LocalSession {
 private token:string|null=null;
 private created=0;
 private last=0;
 constructor(private readonly clock:()=>number=Date.now){}
 open(){if(this.token)throw fault('SESSION_ALREADY_OPEN');return this.issue();}
 private issue(){this.token=nonce();this.created=this.last=this.clock();return{token:this.token,expiresAt:this.created+SESSION.absoluteMs};}
 verify(token:unknown){const now=this.clock();if(!this.token||token!==this.token)throw fault('UNAUTHENTICATED');if(now<this.last||now-this.created>=SESSION.absoluteMs||now-this.last>=SESSION.idleMs){this.clear();throw fault('SESSION_EXPIRED');}this.last=now;}
 renew(token:unknown){this.verify(token);return this.issue();}
 clear(){this.token=null;}
}
