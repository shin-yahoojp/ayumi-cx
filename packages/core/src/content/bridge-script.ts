export const BRIDGE_SCRIPT =
  '(function(){"use strict";' +
  'var w=window,d=document,host=null,shadow=null,last="";' +
  'try{' +
  'var k=w.webkit&&w.webkit.messageHandlers&&w.webkit.messageHandlers.ayumiBridge,a=w.AyumiBridge;' +
  'if(k&&typeof k.postMessage==="function"){host=function(m){k.postMessage(m)}}' +
  'else if(a&&typeof a.postMessage==="function"){host=function(m){a.postMessage(m)}}' +
  '}catch(e){host=null}' +
  'function post(o){if(!host){return}try{host(JSON.stringify(o))}catch(e){}}' +
  'function num(v){return typeof v==="number"&&isFinite(v)?Math.min(100000,Math.max(0,v)):0}' +
  'function report(){' +
  'var b=d.getElementById("ayumi-box");if(!b){return}' +
  'var r=b.getBoundingClientRect();' +
  'var m={type:"ready",x:num(r.left),y:num(r.top),width:num(r.width),height:num(r.height)};' +
  'var s=JSON.stringify(m);if(s===last){return}last=s;post(m)}' +
  'function labelOf(n){' +
  'var v=n.getAttribute("data-ayumi-label");' +
  'if(typeof v!=="string"||v===""){return null}' +
  'return v.length>64?v.slice(0,64):v}' +
  'function linkOf(n){' +
  'if(String(n.tagName).toLowerCase()!=="a"){return null}' +
  'var v=n.getAttribute("data-ayumi-link");if(typeof v!=="string"){return null}' +
  'var i=parseInt(v,10);return String(i)===v&&i>=0?i:null}' +
  'function cancel(e){e.preventDefault()}' +
  'function onClick(e){' +
  'e.preventDefault();' +
  'var n=e.target;' +
  'while(n&&n!==shadow){' +
  'if(n.nodeType===1){' +
  'var act=n.getAttribute("data-ayumi-action"),link=linkOf(n);' +
  'if(act==="close"){post({type:"dismiss"});return}' +
  'if(act==="click"||link!==null){post({type:"click",label:labelOf(n),link:link});return}' +
  '}' +
  'n=n.parentNode}}' +
  'function start(){' +
  'var c=d.getElementById("ayumi-content"),t=d.getElementById("ayumi-template"),' +
  'x=d.getElementById("ayumi-close"),r=d.getElementById("ayumi-root"),b=d.getElementById("ayumi-box");' +
  'if(!c||!t||!t.content||typeof c.attachShadow!=="function"){return}' +
  'shadow=c.attachShadow({mode:"open"});' +
  'shadow.appendChild(t.content);' +
  'if(t.parentNode){t.parentNode.removeChild(t)}' +
  'shadow.addEventListener("click",onClick,false);' +
  'shadow.addEventListener("load",report,true);' +
  'shadow.addEventListener("error",report,true);' +
  'd.addEventListener("click",cancel,true);' +
  'if(x){x.addEventListener("click",function(e){e.preventDefault();post({type:"dismiss"})},false)}' +
  'w.addEventListener("load",report,false);' +
  'if(r&&b&&r.getAttribute("data-modal")==="true"&&typeof b.focus==="function"){try{b.focus()}catch(e){}}' +
  'report()}' +
  'var started=false;' +
  'function wide(){var e=d.documentElement;return w.innerWidth>0||!!(e&&e.clientWidth>0)}' +
  'function begin(){if(!started&&wide()){started=true;start();return}report()}' +
  'function boot(){w.addEventListener("resize",begin,false);begin()}' +
  'if(d.readyState==="loading"){d.addEventListener("DOMContentLoaded",boot,false)}else{boot()}' +
  '})();'

export const BRIDGE_SCRIPT_HASH = 'sha256-6+A5FSTYdjk7ULJWK65f0q/nWj3TzIekd+JMiIlKVA4='
