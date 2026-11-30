/** Production bounds. Test profiles may reduce capacities, never increase them. */
export const OPERATIONS = Object.freeze({profile:3,connectionLimit:10000,rolloverAt:8000,
 commandMs:5000,statusWindowMs:60000,ordinaryBytes:63.5*1024*1024,
 criticalBytes:256*1024,enrollmentBytes:256*1024,segmentBytes:4*1024*1024,
 warningBytes:48*1024*1024,urgentBytes:60*1024*1024,recordBytes:4096});
export type Restriction='pause'|'stop'|'lockdown';
export function restriction(value:unknown):value is Restriction{return value==='pause'||value==='stop'||value==='lockdown';}
export function code(error:unknown,fallback:string){return error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:fallback;}
