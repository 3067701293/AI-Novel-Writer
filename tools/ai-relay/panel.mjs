export const PANEL_HTML = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>书童转发站</title>
<style>
:root{--bg:#f7f8fa;--fg:#1d2433;--muted:#5b6475;--rule:#dde1e8;--accent:#2b4c8c;--box:#eef1f6}
@media (prefers-color-scheme:dark){:root{--bg:#14171e;--fg:#e2e6ee;--muted:#9aa3b5;--rule:#2a303c;--accent:#8fb0ec;--box:#1c212b;color-scheme:dark}}
body{background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;padding:24px max(16px,4vw)}
h1{font-size:22px;margin:0 0 4px}p.m{color:var(--muted);margin:0 0 20px}
.task{border-top:1px solid var(--rule);padding:16px 0;display:grid;gap:8px}
.meta{display:flex;flex-wrap:wrap;gap:8px 14px;font-size:13px;color:var(--muted)}
.chip{background:var(--accent);color:var(--bg);border-radius:4px;padding:0 8px;font-weight:600}
textarea{width:100%;box-sizing:border-box;min-height:140px;background:var(--box);color:var(--fg);border:1px solid var(--rule);border-radius:6px;padding:8px;font:13px/1.5 ui-monospace,Menlo,monospace}
.row{display:flex;gap:8px;flex-wrap:wrap}button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid var(--accent);background:none;color:var(--accent);cursor:pointer}
button.primary{background:var(--accent);color:var(--bg)}.empty{color:var(--muted)}
</style>
<h1>书童转发站</h1><p class="m">复制提示词到任意 AI，把回答粘回来交给书童。页面每 3 秒刷新任务列表。</p>
<div id="list"></div>
<script>
const list=document.getElementById('list');const drafts={};const leases=JSON.parse(sessionStorage.getItem('shutong-relay-leases')||'{}');const workerId=sessionStorage.getItem('shutong-relay-worker')||crypto.randomUUID();sessionStorage.setItem('shutong-relay-worker',workerId);
const saveLeases=()=>sessionStorage.setItem('shutong-relay-leases',JSON.stringify(leases));
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function post(id,action,data){const r=await fetch('/api/tasks/'+id+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const d=await r.json();if(!r.ok)throw Error(d.error);return d;}
async function load(){
  const tasks=await fetch('/api/tasks').then(r=>r.json()).catch(()=>[]);
  for(const el of list.querySelectorAll('textarea'))drafts[el.dataset.id]=el.value;
  if(!tasks.length){list.innerHTML='<p class="empty">现在没有待处理的任务。在书童里点一个生成按钮，任务会出现在这里。</p>';return}
  list.innerHTML=tasks.map(t=>'<div class="task"><div class="meta"><span class="chip">'+escape(t.platform)+'</span><span>'+escape(t.id)+'</span><span>'+escape(t.workflowId)+'</span>'+(t.json?'<span>要求 JSON</span>':'')+'</div><p>'+escape(t.error)+'</p>'+(t.state==='auto'?'<p class="empty">正在自动处理，完成后会交回书童。</p></div>':t.state==='interrupted'?'<p>连接已中断，请在书童中恢复或重试。</p></div>':t.state==='leased'&&!leases[t.id]?'<p>其他处理者已领取，租约到期后可接手。</p></div>':'<div class="row"><button data-copy="'+t.id+'">领取并复制提示词</button></div><textarea data-id="'+t.id+'" placeholder="把 AI 的回答粘贴到这里"></textarea><div class="row"><button class="primary" data-send="'+t.id+'">交回书童</button><button data-renew="'+t.id+'">续租</button><button data-release="'+t.id+'">释放任务</button></div></div>')).join('');
  for(const el of list.querySelectorAll('textarea'))el.value=drafts[el.dataset.id]||'';
}
list.addEventListener('click',async e=>{
  const copy=e.target.dataset.copy,send=e.target.dataset.send,renew=e.target.dataset.renew,release=e.target.dataset.release;
  try{
  if(copy){if(leases[copy])try{await post(copy,'renew',{leaseToken:leases[copy]})}catch(error){if(error.message!=='TASK_LEASE_STALE')throw error;delete leases[copy];saveLeases()}const d=leases[copy]?await fetch('/api/tasks/'+copy).then(r=>r.json()):await post(copy,'claim',{workerId});if(d.task.leaseToken)leases[copy]=d.task.leaseToken;saveLeases();await navigator.clipboard.writeText(d.task.prompt);e.target.textContent='已领取并复制'}
  if(renew){await post(renew,'renew',{leaseToken:leases[renew]});e.target.textContent='已续租'}
  if(release){await post(release,'release',{leaseToken:leases[release]});delete leases[release];saveLeases();await load()}
  if(send){const content=list.querySelector('textarea[data-id="'+send+'"]').value;if(!content.trim())return;
    await post(send,'result',{content,leaseToken:leases[send]});
    e.target.textContent='已交回';delete drafts[send];delete leases[send];saveLeases();setTimeout(load,500)}
  }catch(error){e.target.textContent=error.message}
});
load();setInterval(()=>{if(!list.contains(document.activeElement)||document.activeElement.tagName!=='TEXTAREA')load()},3000);
</script></html>`
