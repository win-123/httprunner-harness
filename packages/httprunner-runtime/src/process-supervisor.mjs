import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { readFile, rm, writeFile } from "node:fs/promises";
let child=null,leasePath=null,stopping=false,closePromise=null,startupComplete=false,pendingChildExit=null,gracefulStdinStop=false;
function send(message){try{if(process.connected)process.send(message);}catch{}}
function waitForClose(target,timeoutMs){
 if(target.exitCode!==null&&target.exitCode!==undefined||target.signalCode!==null&&target.signalCode!==undefined)return Promise.resolve(true);
 return new Promise(resolve=>{
  let done=false;
  const finish=value=>{if(done)return;done=true;clearTimeout(timer);target.off("close",onClose);resolve(value);};
  const onClose=()=>finish(true),timer=setTimeout(()=>finish(false),timeoutMs);
  target.once("close",onClose);
 });
}
async function taskkillTree(force=false){
 if(!child?.pid)return false;
 return new Promise(resolve=>{
  let settled=false;
  const killer=spawn("taskkill",["/PID",String(child.pid),"/T",...(force?["/F"]:[])],{
   windowsHide:true,shell:false,stdio:"ignore",
  });
  const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);};
  const timer=setTimeout(()=>{try{killer.kill();}catch{}finish(false);},5000);
  killer.once("error",()=>finish(false));
  killer.once("close",code=>finish(code===0));
 });
}
function signalChildTree(signal){
 if(!child?.pid)return false;
 try{process.kill(-child.pid,signal);return true;}
 catch(error){
  if(error.code==="ESRCH")return true;
  try{return child.kill(signal);}catch{return false;}
 }
}
async function stopChild(force=false){
 if(!child)return true;
 const childAlreadyExited=child.exitCode!==null&&child.exitCode!==undefined||child.signalCode!==null&&child.signalCode!==undefined;
 const terminateTree=async hard=>{
  if(process.platform==="win32"){
   const handled=await taskkillTree(hard);
   if(!handled){try{child.kill(hard?"SIGKILL":"SIGTERM");}catch{}}
   return handled;
  }
  if(signalChildTree(hard?"SIGKILL":"SIGTERM"))return true;
  try{child.kill(hard?"SIGKILL":"SIGTERM");}catch{}
  return false;
 };
 if(force){
  const treeStopped=await terminateTree(true);
  return (await waitForClose(child,2000))&&treeStopped;
 }
 if(!childAlreadyExited&&gracefulStdinStop){
  try{
   process.stdin.unpipe(child.stdin);
   child.stdin.write("HTTPRUNNER_HARNESS_STOP\n");
   child.stdin.end();
  }catch{}
  if(await waitForClose(child,5000))return true;
 }
 const gracefulTreeStopped=await terminateTree(false);
 if(await waitForClose(child,2000)&&gracefulTreeStopped)return true;
 const forcedTreeStopped=await terminateTree(true);
 return (await waitForClose(child,2000))&&forcedTreeStopped;
}
function childExitCode(code,signal){
 if(Number.isInteger(code))return code;
 const signalNumber=signal&&osConstants.signals?.[signal];
 return Number.isInteger(signalNumber)?128+signalNumber:1;
}
async function shutdown(reason,force=false,exitCode=0){
 if(closePromise)return closePromise;
 stopping=true;
 closePromise=(async()=>{
  if(!await stopChild(force)){send({type:"error",message:"HttpRunner child did not confirm exit during supervisor shutdown."});return false;}
  if(leasePath)await rm(leasePath,{force:true}).catch(()=>{});
  send({type:"stopped",reason});
  try{process.stdin.unpipe();process.stdin.destroy();}catch{}
  try{if(process.connected)process.disconnect();}catch{}
  // Allow queued stdout/stderr writes to drain, then close even if inherited
  // stdio handles remain open after the parent application has disappeared.
  setTimeout(()=>process.exit(exitCode),100);
  return true;
 })();
 return closePromise;
}
process.on("message",async message=>{
 if(message?.type!=="start"||child||stopping)return;
 leasePath=message.leasePath;
 gracefulStdinStop=Array.isArray(message.args)&&message.args[0]==="boom";
 try{
  child=spawn(message.executable,message.args,{cwd:message.cwd,env:message.env,shell:false,detached:process.platform!=="win32",windowsHide:true,stdio:["pipe","pipe","pipe"]});
  child.once("error",error=>{send({type:"error",message:error.message});void shutdown("child-error",false,1);});
  child.once("close",(code,signal)=>{if(!startupComplete){pendingChildExit={code,signal};return;}send({type:"exit",code,signal});void shutdown("child-close",false,childExitCode(code,signal));});
  if(!Number.isSafeInteger(child.pid)||child.pid<1)throw new Error("HttpRunner child process did not receive a valid PID.");
  const lease=JSON.parse(await readFile(leasePath,"utf8"));
  await writeFile(leasePath,JSON.stringify({...lease,childPid:child.pid,state:"running",childStartedAt:new Date().toISOString()}),{mode:0o600});
  if(stopping){await rm(leasePath,{force:true}).catch(()=>{});return;}
  process.stdin.pipe(child.stdin);
  process.stdin.on("end",()=>{try{child.stdin.end();}catch{}});
  child.stdout?.pipe(process.stdout,{end:false});child.stderr?.pipe(process.stderr,{end:false});
  send({type:"started",pid:child.pid});startupComplete=true;if(pendingChildExit){const result=pendingChildExit;pendingChildExit=null;send({type:"exit",code:result.code,signal:result.signal});void shutdown("child-close",false,childExitCode(result.code,result.signal));}
 }catch(error){send({type:"error",message:error.message});void shutdown("spawn-error",false,1);}
});
process.on("message",message=>{if(message?.type==="shutdown")void shutdown(message.reason||"parent-requested-stop",message.force===true);});
process.on("disconnect",()=>{void shutdown("parent-disconnected");});
process.on("SIGTERM",()=>{void shutdown("supervisor-sigterm");});
process.on("SIGINT",()=>{void shutdown("supervisor-sigint");});
