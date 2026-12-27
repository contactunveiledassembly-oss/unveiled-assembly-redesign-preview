// Gather page owner editor and public carousel content.
// pageContent is the existing owner-write/public-read content collection.
const LIMIT = 10;
const KEY = 'ua_preview_gather_carousel_v1';
const DEFAULTS = {
  revision: 0, autoplay: true, seconds: 8, slides: [
    {id:'nights', title:'Assembly\nNights', label:'Gather in person', detail:'Worship, prayer and the Word.', image:'assets/assembly-nights-concept-v2.jpg', href:'events.html', action:'View events and gathering notices', mode:'overlay', visible:true, color:'mono'},
    {id:'prayer', title:'A place\nof prayer', label:'Prayer & fellowship', detail:'Connect with us in prayer and fellowship.', image:'assets/teachings/empty-archway-bw-1600.webp', href:'prayer.html', action:'Explore prayer', mode:'overlay', visible:true, color:'mono'},
    {id:'study', title:'Study\nthe Word', label:'Bible study & classes', detail:'Teaching, understanding and spiritual growth.', image:'assets/teachings/hero-photography-1600.webp', href:'teachings.html', action:'Explore teachings and classes', mode:'overlay', visible:true, color:'mono'},
    {id:'serve', title:'Faith\nin action', label:'Ministry & community', detail:'Discover opportunities to support our community.', image:'assets/give/community-meals-v2.jpg', href:'give.html', action:'Explore community outreach', mode:'overlay', visible:true, color:'color'}
  ]
};
const clone = value => JSON.parse(JSON.stringify(value));
const validId = value => typeof value === 'string' && /^[a-z0-9-]{1,80}$/.test(value);
const text = (value, max) => String(value ?? '').slice(0, max);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const base = new URL('./', import.meta.url);
function url(value, image = false){
  const raw = String(value || '').trim();
  if(!raw) return '';
  if(image && /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(raw) && raw.length <= 650000) return raw;
  try { const parsed = new URL(raw, base); return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : ''; }
  catch { return ''; }
}
function normalizeSlide(s){
  return {id:s.id, title:text(s.title,100), label:text(s.label,100), detail:text(s.detail,240), image:text(s.image,650000), href:text(s.href,2048), action:text(s.action,100), mode:s.mode === 'flyer' ? 'flyer' : 'overlay', visible:s.visible !== false, color:s.color === 'color' ? 'color' : 'mono'};
}
function normalizeSettings(s){
  return {revision:Number.isInteger(s.revision) ? s.revision : 0, autoplay:s.autoplay !== false, seconds:Math.max(3, Math.min(30, Math.round(Number(s.seconds) || 8)))};
}
function newSlide(){
  return {id:crypto.randomUUID().toLowerCase(), title:'New announcement', label:'', detail:'', image:'', href:'', action:'Learn more', mode:'flyer', visible:true, color:'color'};
}
async function prepareImage(file){
  if(!file.type.startsWith('image/') || file.size > 25*1024*1024) throw Error('Choose an image smaller than 25 MB.');
  const source = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve,reject) => { img.onload=resolve; img.onerror=reject; img.src=source; });
    const canvas = document.createElement('canvas');
    let size = Math.min(1800,Math.max(img.naturalWidth,img.naturalHeight));
    while(size >= 600){
      const scale = Math.min(1,size/Math.max(img.naturalWidth,img.naturalHeight));
      canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const ctx=canvas.getContext('2d'); ctx.fillStyle='#000';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
      for(const quality of [.88,.76,.64]){
        const data=canvas.toDataURL('image/jpeg',quality);
        if(data.length <= 620000) return data;
      }
      size=Math.floor(size*.8);
    }
    throw Error('This image is too large after compression. Try a smaller flyer.');
  } finally { URL.revokeObjectURL(source); }
}
export function initGatherManagement({DEMO_MODE,db,firestore}){
  const {doc,getDoc,runTransaction,serverTimestamp} = firestore;
  const manifest = () => doc(db,'pageContent','gather-carousel');
  const slideRef = id => doc(db,'pageContent','gather-slide-'+id);
  let saved=clone(DEFAULTS), draft=null, selected=0, dirty=false, busy=false, ready=false, panel=null, serial=0;
  async function read(admin=false){
    if(DEMO_MODE){
      const raw=localStorage.getItem(KEY); if(!raw)return clone(DEFAULTS);
      const data=JSON.parse(raw);
      return {...normalizeSettings(data), slides:(data.slides||[]).filter(s=>validId(s.id)&&(admin||s.visible!==false)).slice(0,LIMIT).map(normalizeSlide)};
    }
    const snap=await getDoc(manifest());
    if(!snap.exists()) return clone(DEFAULTS);
    const data=snap.data();
    if(!Array.isArray(data.slides)) throw Error('Gather configuration is unavailable.');
    const records=data.slides.filter(s=>validId(s.id)&&(admin||s.visible!==false)).slice(0,LIMIT);
    const docs=await Promise.all(records.map(s=>getDoc(slideRef(s.id))));
    if(docs.some(d=>!d.exists())) throw Error('A saved flyer could not be loaded. Please try again.');
    return {...normalizeSettings(data),slides:docs.map((d,i)=>normalizeSlide({...d.data(),id:records[i].id,visible:records[i].visible!==false}))};
  }
  function publishPublic(state){
    if(!document.getElementById('gatherRoot'))return;
    const slides=state.slides.filter(s=>s.visible!==false).map(s=>({...s,image:url(s.image,true),href:url(s.href)}));
    window.dispatchEvent(new CustomEvent('ua:gather-content',{detail:{...normalizeSettings(state),slides}}));
  }
  if(document.getElementById('gatherRoot')) void read().then(publishPublic).catch(err=>console.error('[gather] public read failed',err));
  function html(){
    return '<div id="gatherEditor" class="site-editor-welcome" style="margin:0"><div class="admin-panel-head"><div><strong>Gather slideshow</strong><p class="admin-hint">Edit up to 10 announcements. Upload a finished flyer or design a title over a photo.</p></div><a class="admin-btn-ghost" href="'+esc(new URL('gather.html',base).href)+'" target="_blank" rel="noopener">Preview live page ↗</a></div><p id="gatherEditorStatus" role="status" aria-live="polite" class="admin-hint">Loading Gather…</p><div id="gatherEditorBody"></div></div>';
  }
  const status = message => { const el=panel?.querySelector('#gatherEditorStatus');if(el)el.textContent=message; };
  function render(){
    if(!panel?.isConnected || !draft)return;
    const body=panel.querySelector('#gatherEditorBody');
    const s=draft.slides[selected];
    const card = s ? '<div class="booking-grid" style="margin-top:16px"><div class="booking-field full"><label for="gsTitle">Slide title / accessible name</label><textarea id="gsTitle" data-field="title" maxlength="100" rows="2">'+esc(s.title)+'</textarea></div><div class="booking-field"><label for="gsMode">Artwork layout</label><select id="gsMode" data-field="mode"><option value="flyer"'+(s.mode==='flyer'?' selected':'')+'>Full flyer (no text overlay)</option><option value="overlay"'+(s.mode==='overlay'?' selected':'')+'>Photo with text overlay</option></select></div><div class="booking-field"><label for="gsColor">Photo treatment</label><select id="gsColor" data-field="color"><option value="color"'+(s.color==='color'?' selected':'')+'>Original color</option><option value="mono"'+(s.color==='mono'?' selected':'')+'>Black & white</option></select></div><div class="booking-field"><label for="gsLabel">Small heading</label><input id="gsLabel" data-field="label" maxlength="100" value="'+esc(s.label)+'"></div><div class="booking-field"><label for="gsDetail">Description</label><input id="gsDetail" data-field="detail" maxlength="240" value="'+esc(s.detail)+'"></div><div class="booking-field full"><label for="gsImage">Image URL</label><input id="gsImage" data-field="image" value="'+esc(s.image.startsWith('data:')?'':s.image)+'" placeholder="'+(s.image.startsWith('data:')?'Uploaded image selected':'https://… or assets/…')+'"><label for="gsUpload" style="margin-top:12px">Upload flyer (JPG, PNG, WebP)</label><input id="gsUpload" type="file" accept="image/jpeg,image/png,image/webp"><button type="button" class="admin-btn-ghost" data-command="clear-image" style="margin-top:8px;align-self:flex-start">Remove image</button></div><div class="booking-field"><label for="gsAction">Caption / action text</label><input id="gsAction" data-field="action" maxlength="100" value="'+esc(s.action)+'"></div><div class="booking-field"><label for="gsHref">Click destination (optional)</label><input id="gsHref" data-field="href" maxlength="2048" value="'+esc(s.href)+'" placeholder="events.html or https://…"></div><label class="booking-field full" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-field="visible" '+(s.visible?'checked':'')+'> Show this slide publicly</label></div><div id="gsPreview" style="position:relative;overflow:hidden;aspect-ratio:16/9;background:#171717;color:#fff;margin-top:16px;border:1px solid #444"></div><p id="gsPreviewCaption" class="admin-hint" style="text-align:center;margin:10px 0 0"></p>' : '<p class="admin-hint">No slides. Add a flyer when you have an announcement.</p>';
    body.innerHTML='<div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap"><strong>'+draft.slides.length+' / '+LIMIT+' slides</strong><button type="button" class="admin-btn-solid" data-command="add" '+(draft.slides.length>=LIMIT?'disabled':'')+'>+ Add Slide</button></div><div style="display:flex;gap:8px;overflow:auto;padding:12px 0">'+draft.slides.map((item,i)=>'<button type="button" class="admin-btn-ghost" data-index="'+i+'" aria-pressed="'+(selected===i)+'" style="flex:0 0 124px;white-space:normal;'+(selected===i?'outline:2px solid currentColor;':'')+'"><span style="display:block;font-size:11px;opacity:.75">Slide '+(i+1)+(item.visible?'':' · Hidden')+'</span><span style="display:block;overflow-wrap:anywhere">'+esc(item.title.replace(/\n/g,' ')||'Untitled')+'</span></button>').join('')+'</div>'+(s?'<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="admin-btn-ghost" data-command="up" '+(selected===0?'disabled':'')+'>← Move earlier</button><button type="button" class="admin-btn-ghost" data-command="down" '+(selected===draft.slides.length-1?'disabled':'')+'>Move later →</button><button type="button" class="admin-btn-ghost" data-command="duplicate" '+(draft.slides.length>=LIMIT?'disabled':'')+'>Duplicate</button><button type="button" class="admin-btn-ghost" data-command="delete">Remove slide</button></div>':'')+card+'<div class="booking-grid" style="margin-top:22px"><label class="booking-field" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-setting="autoplay" '+(draft.autoplay?'checked':'')+'> Auto-advance slides</label><div class="booking-field"><label for="gsSeconds">Seconds per slide (3–30)</label><input id="gsSeconds" type="number" min="3" max="30" data-setting="seconds" value="'+draft.seconds+'"></div></div><p class="admin-hint" style="margin:12px 0">Saved content is public website content. Hidden slides are not displayed, but do not store private Zoom or member-only links here.</p><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px"><button type="button" class="admin-btn-solid" data-command="save">Save changes</button><button type="button" class="admin-btn-ghost" data-command="discard">Discard changes</button></div>';
    preview();
    if(busy) body.querySelectorAll('button,input,select,textarea').forEach(el=>el.disabled=true);
  }
  function preview(){
    const s=draft?.slides[selected], display=panel?.querySelector('#gsPreview');
    if(!s||!display)return;
    display.replaceChildren();
    const image=url(s.image,true);
    if(image){ const img=document.createElement('img');img.src=image;img.alt='';img.style.cssText='position:absolute;inset:0;width:100%;height:100%;object-fit:'+(s.mode==='flyer'?'contain':'cover')+';filter:'+(s.mode==='overlay'&&s.color==='mono'?'grayscale(1)':'none');display.append(img); }
    if(s.mode==='overlay'||!image){
      const cover=document.createElement('div');cover.style.cssText='position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:7%;background:linear-gradient(90deg,#000b,#0002);color:white';
      const label=document.createElement('span');label.textContent=s.label;label.style.cssText='font-size:12px;letter-spacing:.12em;text-transform:uppercase';
      const title=document.createElement('strong');title.textContent=s.title;title.style.cssText='white-space:pre-line;font-size:clamp(20px,4vw,46px);line-height:1.05;font-weight:300;text-transform:uppercase;margin:10px 0';
      const detail=document.createElement('span');detail.textContent=s.detail;detail.style.fontSize='13px';cover.append(label,title,detail);display.append(cover);
    }
    panel.querySelector('#gsPreviewCaption').textContent=s.action+(s.href?' ↗':'');
  }
  function changed(){ dirty=true;status('Unsaved changes. Save when ready to publish.'); }
  function validate(){
    for(let i=0;i<draft.slides.length;i++){
      const s=draft.slides[i];
      if(!s.title.trim()) throw Error('Slide '+(i+1)+': enter a title.');
      if(s.href.trim()&&!url(s.href))throw Error('Slide '+(i+1)+': enter a valid website or relative link.');
      if(s.image.trim()&&!url(s.image,true))throw Error('Slide '+(i+1)+': enter a valid image URL or upload an image.');
      if(s.mode==='flyer'&&!s.image.trim())throw Error('Slide '+(i+1)+': upload a flyer or select photo with text.');
      if(s.href.trim()&&!s.action.trim())throw Error('Slide '+(i+1)+': add a caption for the link.');
    }
  }
  async function save(){
    validate();
    const next={...normalizeSettings(draft),revision:saved.revision+1,slides:draft.slides.map(normalizeSlide)};
    if(DEMO_MODE){
      const raw=localStorage.getItem(KEY);
      if(raw&&normalizeSettings(JSON.parse(raw)).revision!==saved.revision)throw Error('Gather was changed in another tab. Discard and reopen to reload.');
      localStorage.setItem(KEY,JSON.stringify(next));
    }else{
      await runTransaction(db,async tx=>{
        const current=await tx.get(manifest());
        if((current.exists()?normalizeSettings(current.data()).revision:0)!==saved.revision)throw Error('Gather changed in another tab. Discard and reopen to reload.');
        const old=current.exists()&&Array.isArray(current.data().slides)?current.data().slides:[];
        for(const item of old){if(validId(item.id)&&!next.slides.some(s=>s.id===item.id))tx.delete(slideRef(item.id));}
        for(const item of next.slides)tx.set(slideRef(item.id),{...item,updatedAt:serverTimestamp()});
        tx.set(manifest(),{revision:next.revision,autoplay:next.autoplay,seconds:next.seconds,slides:next.slides.map(s=>({id:s.id,visible:s.visible})),updatedAt:serverTimestamp()});
      });
    }
    saved=clone(next);draft=clone(next);dirty=false;publishPublic(next);
  }
  function wire(){
    panel.addEventListener('input',event=>{
      if(busy||!draft)return;
      const el=event.target,s=draft.slides[selected];
      if(el.dataset.field&&s){
        s[el.dataset.field]=el.type==='checkbox'?el.checked:el.value;
        changed();preview();
      }
      if(el.dataset.setting){draft[el.dataset.setting]=el.type==='checkbox'?el.checked:el.value;changed();}
    });
    panel.addEventListener('change',async event=>{
      if(event.target.id!=='gsUpload'||!event.target.files?.[0]||busy||!draft)return;
      const file=event.target.files[0], target=draft.slides[selected];busy=true;render();status('Preparing image…');
      try{target.image=await prepareImage(file);changed();}
      catch(err){status(err.message||'Could not prepare image.');}
      finally{busy=false;render();}
    });
    panel.addEventListener('click',async event=>{
      const btn=event.target.closest('button');if(!btn||busy||!ready||!draft)return;
      if(btn.dataset.index!==undefined){selected=Number(btn.dataset.index);render();return;}
      const cmd=btn.dataset.command;if(!cmd)return;
      if(cmd==='save'){
        if(!dirty){status('No changes to save.');return;}
        busy=true;render();status('Saving Gather…');
        try{await save();status('Saved. Your Gather page is updated.');}
        catch(err){console.error('[gather] save failed',err);status(err.message||'Could not save. Your edits are still here.');}
        finally{busy=false;render();}
        return;
      }
      if(cmd==='discard'){
        busy=true;render();status('Reloading saved slides…');
        try{saved=await read(true);draft=clone(saved);selected=Math.min(selected,Math.max(0,draft.slides.length-1));dirty=false;status('Saved slides restored.');}
        catch(err){status('Could not reload. Your edits are still here.');}
        finally{busy=false;render();}
        return;
      }
      const s=draft.slides[selected];
      if(cmd==='add'&&draft.slides.length<LIMIT){draft.slides.push(newSlide());selected=draft.slides.length-1;}
      else if(cmd==='duplicate'&&s&&draft.slides.length<LIMIT){draft.slides.splice(selected+1,0,{...clone(s),id:crypto.randomUUID().toLowerCase()});selected++;}
      else if(cmd==='delete'&&s){draft.slides.splice(selected,1);selected=Math.max(0,Math.min(selected,draft.slides.length-1));}
      else if(cmd==='up'&&selected>0){[draft.slides[selected-1],draft.slides[selected]]=[draft.slides[selected],draft.slides[selected-1]];selected--;}
      else if(cmd==='down'&&selected<draft.slides.length-1){[draft.slides[selected+1],draft.slides[selected]]=[draft.slides[selected],draft.slides[selected+1]];selected++;}
      else if(cmd==='clear-image'&&s)s.image='';
      else return;
      changed();render();
    });
  }
  async function populate(){
    panel=document.getElementById('gatherEditor');if(!panel)return;
    const mount=panel,seq=++serial;
    wire();
    if(draft&&dirty){ready=true;render();status('Unsaved changes restored.');return;}
    ready=false;
    try{const data=await read(true);if(seq!==serial||!mount.isConnected)return;saved=data;draft=clone(data);selected=0;ready=true;render();status('Ready to edit.');}
    catch(err){if(seq!==serial||!mount.isConnected)return;status('Could not load Gather. Reopen the editor to retry.');console.error('[gather] owner read failed',err);}
  }
  return {html,populate};
}
