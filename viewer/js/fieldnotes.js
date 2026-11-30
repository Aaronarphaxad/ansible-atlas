/* ==========================================================================
 * Field Notes tab
 *
 * An operator's guide built from the repo's own comments and Markdown (see
 * build_field_notes in atlas.py). Topics come from role, playbook and document
 * names; every link is an exact name match; every label shows the rule that set it.
 * ========================================================================== */
const FN=D&&D.fieldnotes?D.fieldnotes:{notes:[],topics:[],shellvars:{},popular:[]};
const FN_NOTE=new Map(FN.notes.map(n=>[n.id,n]));
const FN_TOPIC=new Map(FN.topics.map(t=>[t.id,t]));
const FN_KINDS={gotcha:"Gotcha",howto:"How-to",why:"Why",history:"History",note:"Note"};
const FN_SOURCES={code:"Code comments",guide:"Guides",design:"Design & history docs"};
const fnState={topic:null,q:"",kind:"all",src:{code:true,guide:true,design:false},open:{}};
const FN_PIN_KEY="atlas-pins:"+(D?D.meta.repo_path:"");

function fnPins(){try{return JSON.parse(localStorage.getItem(FN_PIN_KEY)||"[]");}catch(_){return[];}}
function fnSetPins(p){try{localStorage.setItem(FN_PIN_KEY,JSON.stringify(p));}catch(_){}}

// Copy text to the clipboard; falls back to selecting it.
function fnCopyBtn(text,label){
  const b=el("button",{class:"btn fn-copy",title:"Copy to clipboard",onclick:ev=>{ev.stopPropagation();
    const ok=()=>{b.textContent="Copied";setTimeout(()=>b.textContent=label||"Copy",1200);};
    const fallback=()=>{const t=el("textarea",{style:"position:fixed;left:-9999px"});t.value=text;document.body.append(t);t.select();
      try{document.execCommand("copy");ok();}catch(_){}t.remove();};
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(ok,fallback);else fallback();}},label||"Copy");
  return b;
}
function fnPinBtn(text,redraw){
  const on=fnPins().includes(text);
  return el("button",{class:"btn fn-pin"+(on?" on":""),title:on?"Unpin":"Pin to the Field Notes start page",onclick:ev=>{ev.stopPropagation();
    const p=fnPins();const i=p.indexOf(text);if(i>=0)p.splice(i,1);else p.unshift(text);fnSetPins(p.slice(0,60));redraw();}},on?"★":"☆");
}
// One copyable command, with the $VARS it needs.
function fnCmd(text,redraw,extra){
  const needs=[...new Set([...text.matchAll(/\$\{?([A-Z][A-Z0-9_]*)\}?/g)].map(m=>m[1]))].filter(v=>FN.shellvars[v]);
  return el("div",{class:"fn-cmd"},
    el("pre",null,text),
    el("div",{class:"fn-cmd-side"},fnCopyBtn(text),fnPinBtn(text,redraw)),
    (needs.length||extra)?el("div",{class:"fn-cmd-meta"},needs.length?["needs ",...needs.map(v=>el("a",{class:"fn-var",title:"Show where $"+v+" is set",onclick:()=>fnShowVar(v)},"$"+v))," "]:null,extra||null):null);
}
// Inline `code` and **bold** in a line of note text.
function fnInline(s){
  const out=[];const re=/`([^`]+)`|\*\*([^*]+)\*\*/g;let last=0,m;
  while((m=re.exec(s))){if(m.index>last)out.push(s.slice(last,m.index));out.push(m[1]!=null?el("code",null,m[1]):el("b",null,m[2]));last=re.lastIndex;}
  if(last<s.length)out.push(s.slice(last));return out;
}
// A comment's text: paragraphs, plus indented lines kept as code.
function fnCommentBody(text){
  const box=el("div",{class:"fn-body"});let para=[],code=[];
  const flushP=()=>{if(para.length){box.append(el("p",null,fnInline(para.join(" "))));para=[];}};
  const flushC=()=>{if(code.length){box.append(el("pre",{class:"code"},code.join("\n").replace(/\n+$/,"")));code=[];}};
  for(const l of text.split("\n")){
    if(/^( {4}|\t|\$ )/.test(l)&&l.trim()){flushP();code.push(l.replace(/^ {4}/,""));}
    else if(!l.trim()){if(code.length)code.push("");else flushP();}
    else if(/^\s*([-*]|\d+[.)])\s+/.test(l)){flushC();flushP();box.append(el("div",{class:"fn-li"},fnInline(l.trim())));}
    else{flushC();para.push(l.trim());}
  }
  flushC();flushP();return box;
}
function fnKindBadges(n){
  return n.kinds.map(([k,why])=>el("span",{class:"fn-kind k-"+k,title:k==="note"?"No keyword rule matched":`Labelled “${FN_KINDS[k]}” because the note says ${why}`},FN_KINDS[k]));
}
// A topic built from a role or playbook is worth listing even without notes: it still has services and server files.
const fnHasFacts=t=>t.subjects.some(s=>s.type==="role"||s.type==="playbook");
function fnVisible(n){
  if(!fnState.src[n.source])return false;
  if(fnState.kind!=="all"&&!n.kinds.some(k=>k[0]===fnState.kind))return false;
  return true;
}
function fnMatches(n,words){
  if(!words.length)return true;
  const hay=(n.title+" "+n.text+" "+n.file+" "+n.cmds.join(" ")+" "+n.paths.join(" ")+" "+n.units.join(" ")).toLowerCase();
  return words.every(w=>hay.includes(w));
}
function fnNoteCard(n,redraw,open){
  const det=el("details",{class:"fn-note src-"+n.source},el("summary",null,
    el("div",{class:"fn-note-head"},...fnKindBadges(n),el("b",{class:"fn-title"},n.title),
      el("span",{class:"fn-src"},FN_SOURCES[n.source].replace(/ .*/,"")),
      n.topic&&fnState.topic!==n.topic&&FN_TOPIC.get(n.topic)?el("a",{class:"fn-topicchip",onclick:ev=>{ev.preventDefault();fnOpenTopic(n.topic);}},FN_TOPIC.get(n.topic).label):null),
    el("div",{class:"fn-sum"},fnInline(n.summary||""))));
  if(open)det.open=true;
  let filled=false;
  const fill=()=>{if(filled)return;filled=true;
    const body=el("div",{class:"fn-note-body"});
    body.append(el("div",{class:"fn-where"},srcLink(n.file,n.line),n.anchor_id&&ENT[n.anchor_id]&&n.anchor_id!=="file:"+n.file?[" · on ",lnk(n.anchor_id)]:null));
    if(n.source!=="code"&&typeof renderMarkdown==="function")body.append(renderMarkdown(n.text,n.file));else body.append(fnCommentBody(n.text));
    if(n.cmds.length)body.append(el("div",{class:"fn-sub"},"Commands in this note"),...n.cmds.map(c=>fnCmd(c,redraw)));
    if(n.refs.length)body.append(el("div",{class:"fn-sub"},"Mentions"),el("div",{class:"fn-refs"},n.refs.filter(r=>ENT[r]).map(r=>lnk(r))));
    det.append(body);};
  det.addEventListener("toggle",()=>{if(det.open)fill();});
  if(open)fill();
  return det;
}
function fnShowVar(v){
  const defs=FN.shellvars[v]||[];
  const ov=el("div",{class:"overlay",onclick:e=>{if(e.target===ov)ov.remove();}},
    el("div",{class:"sheet"},el("h2",null,"$"+v),
      el("p",{class:"note"},"Set in the repo's notes as:"),
      ...defs.map(d=>{const n=FN_NOTE.get(d.note);return el("div",null,fnCmd(d.line,()=>{}),n?el("div",{class:"note"},"from ",srcLink(n.file,n.line)," — ",n.title):null);}),
      el("p",{class:"note"},"Run the line in your shell before copying commands that use $"+v+".")));
  document.body.append(ov);
}
function fnOpenTopic(id){fnState.topic=id;fnState.q="";if(current!=="notes")setTab("notes");else renderFieldNotes();saveState();}

// The tab.
function renderFieldNotes(){
  const view=$("#view");view.replaceChildren();
  const page=el("div",{class:"page fn-page"});view.append(page);
  // .page is the scroller; keep its position across redraws.
  const redraw=()=>{const y=page.scrollTop;renderFieldNotes();const np=document.querySelector(".fn-page");if(np)np.scrollTop=y;saveState();};
  if(!FN.notes.length&&!FN.topics.length){
    page.append(el("h1",null,"Field Notes"),el("p",{class:"empty"},FN.off?"Field notes need file contents, which this map was built without (--no-sources).":
      "No comments or Markdown notes found in this repo. Everything else in Atlas works as usual."));return;}
  const words=fnState.q.toLowerCase().split(/\s+/).filter(Boolean);
  const q=el("input",{type:"search",class:"fn-q",placeholder:"Search notes, commands, paths, error text…",value:fnState.q,
    oninput:e=>{fnState.q=e.target.value;if(fnState.q.trim())fnState.topic=null;clearTimeout(q._t);q._t=setTimeout(()=>{const pos=e.target.selectionStart;redraw();const nq=document.querySelector(".fn-q");if(nq){nq.focus();nq.setSelectionRange(pos,pos);}},200);}});
  const kinds=el("div",{class:"chips"},[["all","All"],...Object.entries(FN_KINDS)].map(([k,n])=>el("span",{class:"chip"+(fnState.kind===k?" on":""),onclick:()=>{fnState.kind=k;redraw();}},n)));
  const srcs=el("div",{class:"chips"},Object.entries(FN_SOURCES).map(([k,n])=>el("span",{class:"chip"+(fnState.src[k]?" on":""),title:k==="design"?"Dated plans, specs and briefs: history and context":"",onclick:()=>{fnState.src[k]=!fnState.src[k];redraw();}},(fnState.src[k]?"✓ ":"")+n)));
  page.append(el("div",{class:"fn-top"},el("h1",null,"Field Notes"),q),
    el("div",{class:"fn-filters"},kinds,srcs),
    el("p",{class:"note"},`${FN.notes.length} notes from this repo's comments and docs, grouped by the names of its roles, playbooks and documents. Links are exact name matches; hover a label to see the rule that set it. Nothing here is generated or guessed.`));
  const grid=el("div",{class:"fn-grid"});page.append(grid);
  const side=el("div",{class:"fn-side"}),main=el("div",{class:"fn-main"});grid.append(side,main);

  // Topic list (counts follow the filters)
  const visibleIn=t=>t.notes.map(i=>FN_NOTE.get(i)).filter(n=>n&&fnVisible(n)&&fnMatches(n,words));
  side.append(el("a",{class:"fn-tl"+(fnState.topic===null&&!words.length?" on":""),onclick:()=>{fnState.topic=null;fnState.q="";redraw();}},"★ Start here"));
  for(const t of FN.topics){
    const vis=visibleIn(t).length;
    const facts=fnHasFacts(t);
    if(!vis&&!facts&&!words.length)continue;
    if(words.length&&!vis)continue;
    side.append(el("a",{class:"fn-tl"+(fnState.topic===t.id?" on":""),onclick:()=>{fnState.topic=t.id;renderFieldNotes();saveState();}},
      el("span",null,t.label),el("span",{class:"fn-n"},String(vis))));
  }

  if(words.length&&!fnState.topic){         // search across everything
    const hits=FN.notes.filter(n=>fnVisible(n)&&fnMatches(n,words));
    fnAdd(main,el("h2",null,`${hits.length} matching note${hits.length===1?"":"s"}`));
    hits.slice(0,200).forEach(n=>fnAdd(main,fnNoteCard(n,redraw,hits.length<=3)));
    if(hits.length>200)fnAdd(main,el("p",{class:"note"},"Showing the first 200. Narrow the search to see more."));
    if(!hits.length)fnAdd(main,el("p",{class:"empty"},"Nothing matches. Design & history docs are "+(fnState.src.design?"included.":"hidden; switch them on above to search them too.")));
    return;
  }
  if(!fnState.topic||!FN_TOPIC.get(fnState.topic)){fnHome(main,redraw);return;}
  fnTopic(main,FN_TOPIC.get(fnState.topic),words,redraw);
}

// Append, skipping empty sections (el().append(null) would print "null").
function fnAdd(host,...kids){for(const k of kids.flat())if(k!=null&&k!==false)host.append(k);}
function fnSection(title,count,...kids){
  const items=kids.flat().filter(Boolean);
  if(!items.length)return null;
  // Closed by default so a topic opens as a short list of headings; what you open stays open
  // (across redraws such as pinning, and for the rest of this browser session).
  const d=el("details",{class:"fn-sec"},el("summary",null,title,count!=null?el("span",{class:"fn-n"},String(count)):null),el("div",null,...items));
  d.open=fnState.open[title]??FN_OPEN_DEFAULT.has(title);
  d.addEventListener("toggle",()=>{fnState.open[title]=d.open;saveState();});
  return d;
}
const FN_OPEN_DEFAULT=new Set(["Pinned commands"]);

function fnHome(main,redraw){
  const pins=fnPins();
  fnAdd(main,fnSection("Pinned commands",pins.length,pins.length?pins.map(c=>fnCmd(c,redraw)):el("p",{class:"note"},"Pin (☆) any command to keep it here. Pins are stored in this browser only.")));
  const uses={};for(const n of FN.notes)for(const u of n.uses)uses[u]=(uses[u]||0)+1;
  const vars=Object.keys(FN.shellvars).filter(v=>uses[v]).sort((a,b)=>uses[b]-uses[a]||a.localeCompare(b)).slice(0,24);
  fnAdd(main,fnSection("Shell variables the notes rely on",vars.length,
    el("p",{class:"note"},"Commands in the notes use these. Set them in your shell first (most-used first)."),
    vars.map(v=>{const d=FN.shellvars[v][0];const n=FN_NOTE.get(d.note);
      return el("div",{class:"fn-var-row"},el("b",{class:"mono"},"$"+v),el("span",{class:"fn-n"},`used in ${uses[v]} note${uses[v]===1?"":"s"}`),
        fnCmd(d.line,redraw,n?["set in ",srcLink(n.file,n.line),FN.shellvars[v].length>1?el("a",{class:"fn-var",onclick:()=>fnShowVar(v)},` +${FN.shellvars[v].length-1} other value(s)`):null]:null));})));
  fnAdd(main,fnSection("Commands that appear in several notes",FN.popular.length,FN.popular.map(c=>fnCmd(c,redraw))));
  const cards=FN.topics.filter(t=>t.notes.some(i=>fnVisible(FN_NOTE.get(i)))||fnHasFacts(t)).map(t=>{
    const ns=t.notes.map(i=>FN_NOTE.get(i)).filter(fnVisible);
    const g=ns.filter(n=>n.kinds[0][0]==="gotcha").length,hw=ns.filter(n=>n.kinds.some(k=>k[0]==="howto")).length;
    return el("div",{class:"card fn-card",onclick:()=>fnOpenTopic(t.id)},el("b",null,t.label),
      el("span",null,`${ns.length} notes${g?` · ${g} gotchas`:""}${hw?` · ${hw} how-tos`:""}`),
      el("span",{class:"note"},[t.units.length?`${t.units.length} services`:"",t.paths.length?`${t.paths.length} server paths`:""].filter(Boolean).join(" · ")));});
  fnAdd(main,el("h2",null,"Topics"),el("div",{class:"cards fn-cards"},cards));
}

function fnSubjects(subj){
  const item=s=>ENT[s.id]?lnk(s.id,s.label):el("span",{class:"mono"},s.label);
  const join=a=>a.map(item).flatMap((x,i)=>i?[" · ",x]:[x]);
  const box=el("div",{class:"fn-subjects"},"From: ",...join(subj.slice(0,6)));
  if(subj.length>6){const more=el("a",{class:"fn-var",onclick:()=>{more.replaceWith(" · ",...join(subj.slice(6)));}},` +${subj.length-6} more`);box.append(more);}
  return box;
}
function fnTopic(main,t,words,redraw){
  fnAdd(main,el("h2",{class:"fn-h"},t.label),
    fnSubjects(t.subjects));
  if(t.needs.length)fnAdd(main,el("div",{class:"warnbox fn-needs"},"Commands here use ",...t.needs.map(v=>el("a",{class:"fn-var",onclick:()=>fnShowVar(v)},"$"+v)).flatMap((x,i)=>i?[" ",x]:[x]),
    ". Click one to see how the notes set it."));
  const notes=t.notes.map(i=>FN_NOTE.get(i)).filter(n=>n&&fnVisible(n)&&fnMatches(n,words));
  const ids=new Set(notes.map(n=>n.id));
  const cmds=t.commands.filter(c=>c.notes.some(i=>ids.has(i)));
  fnAdd(main,fnSection("Commands",cmds.length,cmds.slice(0,60).map(c=>{const n=FN_NOTE.get(c.notes[0]);
    return fnCmd(c.run,redraw,n?["from ",srcLink(n.file,n.line),c.notes.length>1?` (+${c.notes.length-1} more)`:""]:null);}),
    cmds.length>60?el("p",{class:"note"},`${cmds.length-60} more in the notes below.`):null));
  const unitCmd=u=>u.unit.includes("{{")?null:`journalctl -u ${u.unit} -n 100 --no-pager`;
  fnAdd(main,fnSection("Logs and services",t.units.length+t.logs.length,
    t.units.map(u=>el("div",{class:"fn-row"},el("b",{class:"mono"},u.unit),
      el("span",{class:"note"},u.from==="repo"?["installed by role ",lnk("role:"+u.role,u.role)]:"mentioned in the notes"),
      unitCmd(u)?fnCmd(unitCmd(u),redraw):el("p",{class:"note"},"Name is templated; fill in the value for the host.")) ),
    t.logs.map(l=>el("div",{class:"fn-row"},el("b",{class:"mono"},l.path),el("span",{class:"note"},"log path mentioned in the notes"),
      fnCmd(l.path.endsWith("/")?`sudo ls -lt ${l.path} | head`:`sudo tail -n 100 ${l.path}`,redraw)))));
  fnAdd(main,fnSection("Files on the servers",t.paths.length,t.paths.slice(0,80).map(p=>el("div",{class:"fn-row fn-path"},
    el("span",{class:"mono"},p.path),fnCopyBtn(p.path),
    el("span",{class:"note"},p.tasks.length?["written by ",...p.tasks.slice(0,3).filter(x=>ENT[x]).map(x=>lnk(x))]:"mentioned in the notes",
      p.tpl&&ENT[p.tpl]?[" from ",lnk(p.tpl)]:null)))));
  const by=k=>notes.filter(n=>n.kinds[0][0]===k);
  const gotchas=by("gotcha"),howtos=notes.filter(n=>n.kinds[0][0]!=="gotcha"&&n.kinds.some(k=>k[0]==="howto"));
  const rest=notes.filter(n=>!gotchas.includes(n)&&!howtos.includes(n));
  const order=a=>a.slice().sort((x,y)=>["guide","code","design"].indexOf(x.source)-["guide","code","design"].indexOf(y.source));
  fnAdd(main,fnSection("Gotchas",gotchas.length,order(gotchas).map(n=>fnNoteCard(n,redraw))));
  fnAdd(main,fnSection("How-tos",howtos.length,order(howtos).map(n=>fnNoteCard(n,redraw))));
  fnAdd(main,fnSection("Background (why, history, notes)",rest.length,order(rest).map(n=>fnNoteCard(n,redraw))));
  if(!notes.length)fnAdd(main,el("p",{class:"empty"},"No notes match the filters in this topic."));
}
