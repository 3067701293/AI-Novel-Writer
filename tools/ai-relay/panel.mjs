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
h2{font-size:17px;margin:0 0 12px}section{margin-top:24px}form{padding:16px;background:var(--box);border:1px solid var(--rule);border-radius:8px}
.fields{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:12px}.fields label{display:grid;gap:4px;flex:1 1 200px}
select{min-width:0;width:100%;padding:7px;font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--rule);border-radius:6px}
button:disabled{opacity:.55;cursor:default}output{display:block;margin-top:8px}.runs{list-style:none;padding:0}.runs li{border-top:1px solid var(--rule);padding:8px 0}.runs code{font-size:12px;overflow-wrap:anywhere}
</style>
<h1>书童转发站</h1>
<section aria-labelledby="codex-title">
  <h2 id="codex-title">Codex 自动转接设置</h2>
  <form id="codex-settings"><div class="fields">
    <label>模型<select id="codex-model" disabled></select></label>
    <label>推理强度<select id="codex-effort" disabled></select></label>
  </div><div class="row"><button id="codex-save" class="primary" disabled>保存</button><button id="codex-reload" type="button">刷新可用模型</button></div>
  <output id="codex-status" role="status"></output></form>
</section>
<section aria-labelledby="runs-title"><h2 id="runs-title">近期 Codex 请求</h2><ul id="codex-runs" class="runs"></ul></section>
<section aria-labelledby="tasks-title"><h2 id="tasks-title">待处理任务</h2><div id="list"></div></section>
<script>
const list=document.getElementById('list');const drafts={};const leases=JSON.parse(sessionStorage.getItem('shutong-relay-leases')||'{}');const workerId=sessionStorage.getItem('shutong-relay-worker')||crypto.randomUUID();sessionStorage.setItem('shutong-relay-worker',workerId);
const saveLeases=()=>sessionStorage.setItem('shutong-relay-leases',JSON.stringify(leases));
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const modelSelect=document.getElementById('codex-model');
const effortSelect=document.getElementById('codex-effort');
const saveButton=document.getElementById('codex-save');
const reloadButton=document.getElementById('codex-reload');
const status=document.getElementById('codex-status');
const runs=document.getElementById('codex-runs');
let settings;
function fillEfforts(value){
  const active=modelSelect.value?settings.models.find(model=>model.model===modelSelect.value):
    settings.models.find(model=>model.isDefault)||settings.models[0];
  const efforts=active?.efforts||[];
  effortSelect.replaceChildren(new Option('继承 Codex',''),...efforts.map(effort=>new Option(effort,effort)));
  if(value&&!efforts.includes(value))effortSelect.add(new Option(value+'（当前不可用）',value));
  effortSelect.value=value||'';
}
function showSettings(data){
  settings=data;
  const models=data.models||[];
  const defaultModel=models.find(model=>model.isDefault)||models[0];
  const configured=models.find(model=>model.model===data.model||model.id===data.model);
  modelSelect.replaceChildren(new Option(defaultModel?'跟随 Codex 默认模型（'+defaultModel.model+'）':'跟随 Codex 默认模型',''),
    ...models.map(model=>new Option(model.displayName===model.model?model.model:model.displayName+' ('+model.model+')',model.model)));
  if(data.model&&!configured)modelSelect.add(new Option(data.model+'（当前不可用）',data.model));
  modelSelect.value=configured?.model||data.model||'';
  fillEfforts(data.effort);
}
async function updateSettings(selection){
  modelSelect.disabled=effortSelect.disabled=saveButton.disabled=reloadButton.disabled=true;
  status.textContent=selection?'正在验证并保存设置…':'正在读取 Codex 可用模型…';
  try{
    const response=await fetch('/api/codex/settings',selection?{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(selection)}:undefined);
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    showSettings({...data,models:data.models||[]});
    status.textContent=data.mode!=='app-server'?'当前 Codex 通道使用 '+data.mode+'。此处管理 app-server 自动转接。':
      selection?'已保存，新提交的请求会使用此设置。':'设置在新请求到达时读取。继承的推理强度可在请求日志中核对。';
  }catch(error){
    const labels={CODEX_MODEL_UNAVAILABLE:'该模型当前不可用，请刷新并重新选择。',CODEX_EFFORT_UNAVAILABLE:'该模型不支持这个推理强度。',
      INVALID_CHANNEL_CONFIG:'Codex 通道缺少有效的启动命令，请检查转发站配置。',
      CODEX_CONFIG_CHANGED:'配置已被其他程序修改，请刷新后重试。',CODEX_CONFIG_MISSING:'转发站配置文件不存在。'};
    status.textContent=labels[error.message]||(error.message.startsWith('CHATGPT_LOGIN_REQUIRED')?'请先在终端运行 codex login。':error.message);
  }finally{
    reloadButton.disabled=false;
    modelSelect.disabled=effortSelect.disabled=saveButton.disabled=!settings?.models.length;
  }
}
modelSelect.addEventListener('change',()=>fillEfforts(''));
reloadButton.addEventListener('click',()=>updateSettings());
document.getElementById('codex-settings').addEventListener('submit',event=>{
  event.preventDefault();
  updateSettings({model:modelSelect.value||null,effort:effortSelect.value||null});
});
async function loadRuns(){
  try{
    const response=await fetch('/api/codex/runs');
    if(!response.ok)throw Error();
    const tasks=await response.json();
    const states={pending:'等待领取',auto:'自动处理中',leased:'人工处理中',completed:'候选已交回',interrupted:'已中断',failed:'失败',cancelled:'已中止'};
    const phases={starting:'启动 Codex',accepted:'Codex 已接受',generating:'生成中',retrying:'Codex 正在重试',output:'收到候选输出',validating:'校验候选',failed:'自动转接失败'};
    const workflows={running:'进行中',completed:'已完成并保存',failed:'失败',cancelled:'已中止',interrupted:'已中断'};
    runs.innerHTML=tasks.map(task=>{
      const codex=task.codex;
      const effort=codex?.effort?codex.effort+(codex.effortSource==='explicit'?'（已指定）':'（Codex 线程回报）'):'推理强度未记录';
      const execution=codex?[codex.model,effort,codex.reroutedModel?'Codex 改派至 '+codex.reroutedModel:'']:
        [({manual:'人工交回',cli:'CLI 交回'})[task.transport]||'暂无模型回执'];
      const details=[...execution,task.workflowStatus?'书童工作流 '+(workflows[task.workflowStatus]||task.workflowStatus):''].filter(Boolean).map(escape).join(' · ');
      const state=task.state==='auto'||task.state==='pending'?phases[task.phase]||states[task.state]:states[task.state];
      return '<li><strong>'+escape(task.purpose)+' · '+escape(state)+'</strong><div>'+details+'</div><div class="meta">'+escape(new Date(task.at).toLocaleString())+'<code>'+escape(task.id)+'</code></div></li>';
    }).join('')||'<li class="empty">还没有 Codex 请求。</li>';
  }catch{runs.innerHTML='<li class="empty">暂时无法读取请求记录。</li>'}
}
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
updateSettings();loadRuns();load();setInterval(()=>{loadRuns();if(!list.contains(document.activeElement)||document.activeElement.tagName!=='TEXTAREA')load()},3000);
</script></html>`
