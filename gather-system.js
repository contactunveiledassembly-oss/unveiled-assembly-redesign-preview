// Gather page owner editor and public carousel content.
// pageContent is the existing owner-write/public-read content collection.
const LIMIT = 10;
const DEFAULT_EXTRAS={
  weeklyEnabled:true,weeklyTitle:'This week at the Assembly',
  onlineEnabled:true,onlineTitle:'Beyond the walls.',onlineDescription:'Gather with us wherever you are.',onlineImage:'assets/teachings/hero-photography-1600.webp',
  onlineLinks:[{label:'Online prayer',href:'prayer.html'},{label:'Online studies',href:'teachings.html'}],
  communityEnabled:true,communityTitle:'Find your place.',
  communityItems:[{title:'Fellowship',image:'assets/teachings/empty-archway-bw-1600.webp',href:'prayer.html'},{title:'Outreach',image:'assets/give/community-meals-v2.jpg',href:'give.html'}],
  faqEnabled:true,faqTitle:'Before you gather.',
  faqs:[{question:'How do I join online?',answer:'Follow the direct gathering link or sign in to My Assembly for private meetings available to you.'},{question:'Where can I find upcoming events?',answer:'View the featured announcements and gathering schedule on this page.'},{question:'How can I get involved?',answer:'Explore our ministry opportunities or contact the Assembly.'}]
};

const DEFAULT_EXPERIENCES={"title":"Life in the Assembly.","description":"Discover a community centered on Christ, strengthened through fellowship, equipped through the Word, and expressed through service. Our community gatherings and ministries are free. The School offers a separate, tuition-based educational experience.","items":[{"id":"prayer-room","title":"The Prayer Room.","label":"Online · Free","description":"A space for believers to come together in consistent prayer, intercession and fellowship. Our prayer gatherings are centered on communion with God and strengthening one another through faith.","audience":"For anyone seeking a consistent prayer life and a community to pray alongside.","image":"assets/teachings/empty-archway-bw-1600.webp","schedule":"","visible":true,"links":[{"label":"Explore prayer","href":"prayer.html","kind":"public"},{"label":"Member prayer access","kind":"member","href":""}],"category":"gathering"},{"id":"study-the-word","title":"Study the Word.","label":"Online · Free","description":"More than listening to a sermon, our Bible studies are designed to equip believers to read, understand and interpret Scripture for themselves. Together, we explore biblical context, sound interpretation and the revelation of Jesus Christ throughout Scripture.","audience":"For beginners and experienced believers who desire a deeper understanding of the Bible.","image":"assets/teachings/hero-photography-1600.webp","schedule":"","visible":true,"links":[{"label":"Upcoming study notices","href":"#gatherCarousel","kind":"public"}],"category":"gathering"},{"id":"assembly-nights","title":"Assembly Nights.","label":"In person · Free","description":"An opportunity to experience the life of The Assembly beyond the digital space. We gather in person for biblical teaching, prayer, worship and fellowship, creating meaningful connections within the body of Christ.","audience":"For those seeking in-person ministry and Christian community.","image":"assets/assembly-nights-concept-v2.jpg","schedule":"","visible":true,"links":[{"label":"Upcoming gatherings","href":"events.html","kind":"public"}],"category":"gathering"},{"id":"her","title":"H.E.R.","name":"His Expression Revealed","category":"community","label":"Women's Ministry · Free","description":"A community for women in Christ to find support, encouragement and genuine sisterhood. H.E.R. creates space for honest conversations, fellowship, prayer and practical acts of care.","audience":"Women seeking community and encouragement, including single mothers and young women in need of support.","activities":"Women's fellowship\nPrayer and encouragement\nMentorship and support for young women\nPractical assistance for single mothers\nCommunity giveaways and outreach","schedule":"Monthly or biweekly gatherings. Upcoming dates to be announced.","image":"assets/gather/community-triptych.png","imageAlign":"left","visible":true,"links":[{"label":"Join the community","kind":"public","href":"connect.html?community=her&intent=join#community-contact"},{"label":"Request support","kind":"public","href":"connect.html?community=her&intent=support#community-contact"}]},{"id":"him","title":"H.I.M.","name":"His Image in Men","category":"community","label":"Men's Ministry · Free","description":"A brotherhood for men in Christ to strengthen one another through fellowship, honest conversation, prayer, and practical support. H.I.M. encourages men to grow in their identity in Christ and serve their families and communities.","audience":"Men seeking brotherhood and support, including single fathers and men facing hardship.","activities":"Men's fellowship\nBrotherhood and encouragement\nMentorship\nPractical support for single fathers\nCommunity giveaways and outreach","schedule":"Monthly or biweekly gatherings. Upcoming dates to be announced.","image":"assets/gather/community-triptych.png","imageAlign":"center","visible":true,"links":[{"label":"Join the community","kind":"public","href":"connect.html?community=him&intent=join#community-contact"},{"label":"Request support","kind":"public","href":"connect.html?community=him&intent=support#community-contact"}]},{"id":"gen-u","title":"GEN U","name":"Generation Unveiled","category":"community","label":"Young Adult Ministry · Free","description":"A community of young believers putting their faith into action through evangelism, service, fellowship and intentional outreach. GEN U brings young people together to share Christ and make a practical difference in their communities.","audience":"Young adults under 35 seeking fellowship, evangelism and opportunities to serve.","activities":"Evangelism\nYoung adult fellowship\nCommunity service projects\nFood drives and outreach\nVolunteer opportunities","schedule":"Monthly or biweekly gatherings. Upcoming dates to be announced.","image":"assets/gather/community-triptych.png","imageAlign":"right","visible":true,"links":[{"label":"Join the community","kind":"public","href":"connect.html?community=gen-u&intent=join#community-contact"},{"label":"Get involved","kind":"public","href":"connect.html?community=gen-u&intent=serve#community-contact"}]},{"id":"unveiled-school","title":"The Unveiled School.","label":"Structured education · Tuition based","description":"A dedicated learning environment for believers pursuing specialized spiritual development. Distinct from our free community Bible studies, the school offers structured courses, practical exercises and intentional instruction in prophetic ministry, discernment, spiritual gifting and biblical foundations.","audience":"For individuals seeking focused training beyond our regular community Bible studies.","image":"assets/teachings/hero-staircase-1600.webp","schedule":"","visible":true,"links":[{"label":"View courses","href":"teachings.html#teachingLibrary","kind":"public"},{"label":"Student access","kind":"member","href":""}],"category":"education"}],"version":2};
const EXPERIENCE_LIMIT=20;
function normalizeExperiences(raw){
  const v={...DEFAULT_EXPERIENCES,...(raw||{})};
  const items=Array.isArray(v.items)?v.items.slice():DEFAULT_EXPERIENCES.items.slice();
  // Add the three new communities once to older saved configurations, preserving custom content.
  if(raw&&raw.version!==2){
    for(const p of DEFAULT_EXPERIENCES.items.filter(p=>p.category==='community'))if(!items.some(item=>item?.id===p.id))items.push(p);
  }
  return {version:2,title:text(v.title==='Grow with us.'?DEFAULT_EXPERIENCES.title:v.title,100),description:text(v.description==='Discover the different expressions of ministry, fellowship and education within The Unveiled Assembly. Our community gatherings and Bible studies are free. The School offers a separate, tuition-based educational experience.'?DEFAULT_EXPERIENCES.description:v.description,600),items:items.filter(p=>p&&validId(p.id)).slice(0,EXPERIENCE_LIMIT).map(p=>({id:p.id,title:text(p.title,100),name:text(p.name,140),category:['gathering','community','education'].includes(p.category)?p.category:(p.id==='unveiled-school'?'education':['her','him','gen-u'].includes(p.id)?'community':'gathering'),label:text(p.label,100),description:text(p.description,1200),audience:text(p.audience,600),activities:text(p.activities,1200),image:text(p.image,2048),imageAlign:['left','center','right'].includes(p.imageAlign)?p.imageAlign:'whole',schedule:text(p.schedule,500),visible:p.visible!==false,links:(Array.isArray(p.links)?p.links:[]).slice(0,4).map(l=>({label:text(l.label,100),kind:l.kind==='member'?'member':'public',href:l.kind==='member'?'':text(l.href,2048)}))}))};
}
function publicExperiences(raw){const e=normalizeExperiences(raw);return {...e,items:e.items.filter(p=>p.visible).map(p=>({...p,image:url(p.image),links:p.links.map(l=>({...l,href:l.kind==='member'?'':url(l.href.startsWith('#')?'gather.html'+l.href:l.href)})).filter(l=>l.label&&(l.kind==='member'||l.href))}))};}
const PROGRAM_LIMIT=20, LINK_LIMIT=5;
const DEFAULT_PROGRAMS=[
{id:'nights',title:'Assembly Nights',subtitle:'Special gatherings',description:'Gather in worship, prayer, and the Word.',image:'assets/assembly-nights-concept-v2.jpg',mode:'direct',href:'events.html',action:'View events',visible:true,links:[]},
{id:'prayer',title:'Prayer & Fellowship',subtitle:'Recurring gatherings',description:'Gather together in prayer and fellowship.',image:'assets/teachings/empty-archway-bw-1600.webp',mode:'expand',visible:true,links:[{title:'Corporate Prayer',description:'Discover prayer and gathering information.',href:'prayer.html',action:'Explore prayer',kind:'public'},{title:'Member gatherings',description:'Sign in for your available private gathering information.',action:'My Assembly',kind:'member'}]},
{id:'study',title:'Bible Study',subtitle:'Teaching & formation',description:'Grow in understanding through Scripture-rich teaching.',image:'assets/teachings/hero-photography-1600.webp',mode:'expand',visible:true,links:[{title:'Upcoming Bible studies & classes',href:'teachings.html',action:'Explore classes',kind:'public'}]},
{id:'outreach',title:'Ministry & Outreach',subtitle:'Faith in action',description:'Discover opportunities to serve and support the community.',image:'assets/give/community-meals-v2.jpg',mode:'expand',visible:true,links:[{title:'Community outreach',href:'give.html',action:'View outreach',kind:'public'}]}];

const KEY = 'ua_preview_gather_carousel_v1';
const DEFAULTS = {
  revision: 0, autoplay: true, seconds: 8, experiences:DEFAULT_EXPERIENCES, extras:DEFAULT_EXTRAS, programs: DEFAULT_PROGRAMS, slides: [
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
function format(value){return ['online','inperson','hybrid'].includes(value)?value:'';}
function normalizeExtras(raw){
  const e={...DEFAULT_EXTRAS,...(raw||{})};
  return {weeklyEnabled:e.weeklyEnabled!==false,weeklyTitle:text(e.weeklyTitle,100),onlineEnabled:e.onlineEnabled!==false,onlineTitle:text(e.onlineTitle,100),onlineDescription:text(e.onlineDescription,600),onlineImage:text(e.onlineImage,2048),communityEnabled:e.communityEnabled!==false,communityTitle:text(e.communityTitle,100),faqEnabled:e.faqEnabled!==false,faqTitle:text(e.faqTitle,100),
    onlineLinks:(Array.isArray(e.onlineLinks)?e.onlineLinks:[]).slice(0,4).map(l=>({label:text(l.label,100),href:text(l.href,2048)})),
    communityItems:(Array.isArray(e.communityItems)?e.communityItems:[]).slice(0,6).map(l=>({title:text(l.title,100),image:text(l.image,2048),href:text(l.href,2048)})),
    faqs:(Array.isArray(e.faqs)?e.faqs:[]).slice(0,10).map(f=>({question:text(f.question,180),answer:text(f.answer,1000)}))};
}
function publicExtras(raw){const e=normalizeExtras(raw);return {...e,onlineImage:url(e.onlineImage),onlineLinks:e.onlineLinks.map(l=>({...l,href:url(l.href)})).filter(l=>l.label&&l.href),communityItems:e.communityItems.map(l=>({...l,image:url(l.image),href:url(l.href)})).filter(l=>l.title&&l.href),faqs:e.faqs.filter(f=>f.question&&f.answer)};}
function normalizeSlide(s){
  return {id:s.id, title:text(s.title,100), label:text(s.label,100), detail:text(s.detail,240), image:text(s.image,650000), href:text(s.href,2048), action:text(s.action,100), mode:s.mode === 'flyer' ? 'flyer' : 'overlay', visible:s.visible !== false, color:s.color === 'color' ? 'color' : 'mono', detailTitle:text(s.detailTitle,100), description:text(s.description,600), date:text(s.date,10), time:text(s.time,5), location:text(s.location,160),format:format(s.format)};
}
function normalizeProgram(p){
return {id:p.id,title:text(p.title,100),subtitle:text(p.subtitle,100),description:text(p.description,600),image:text(p.image,2048),mode:p.mode==='direct'?'direct':'expand',href:text(p.href,2048),action:text(p.action,100),date:text(p.date,10),time:text(p.time,5),location:text(p.location,160),format:format(p.format),visible:p.visible!==false,links:(Array.isArray(p.links)?p.links:[]).slice(0,LINK_LIMIT).map(l=>({title:text(l.title,100),description:text(l.description,300),action:text(l.action,100),kind:l.kind==='member'?'member':'public',href:l.kind==='member'?'':text(l.href,2048)}))};
}
function normalizePrograms(p){return (Array.isArray(p)?p:DEFAULT_PROGRAMS).filter(p=>p&&validId(p.id)).slice(0,PROGRAM_LIMIT).map(normalizeProgram);}
function publicPrograms(p){return normalizePrograms(p).filter(p=>p.visible).map(p=>({...p,image:url(p.image),href:url(p.href),links:p.links.map(l=>({...l,href:l.kind==='member'?'':url(l.href)}))}));}
function newProgram(){return normalizeProgram({id:crypto.randomUUID(),title:'New program',mode:'expand',visible:true,links:[]});}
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
  const {doc,getDoc,runTransaction,serverTimestamp,collection,getDocs} = firestore;
  const manifest = () => doc(db,'pageContent','gather-carousel');
  const slideRef = id => doc(db,'pageContent','gather-slide-'+id);
  let saved=clone(DEFAULTS), draft=null, selected=0, dirty=false, busy=false, ready=false, panel=null, serial=0, selectedProgram=0;
  async function read(admin=false){
    if(DEMO_MODE){
      const raw=localStorage.getItem(KEY); if(!raw)return clone(DEFAULTS);
      const data=JSON.parse(raw);
      return {...normalizeSettings(data), programs:normalizePrograms(data.programs), extras:normalizeExtras(data.extras),experiences:normalizeExperiences(data.experiences), slides:(data.slides||[]).filter(s=>validId(s.id)&&(admin||s.visible!==false)).slice(0,LIMIT).map(normalizeSlide)};
    }
    const snap=await getDoc(manifest());
    if(!snap.exists()) return clone(DEFAULTS);
    const data=snap.data();
    if(!Array.isArray(data.slides)) throw Error('Gather configuration is unavailable.');
    const records=data.slides.filter(s=>validId(s.id)&&(admin||s.visible!==false)).slice(0,LIMIT);
    const docs=await Promise.all(records.map(s=>getDoc(slideRef(s.id))));
    if(docs.some(d=>!d.exists())) throw Error('A saved flyer could not be loaded. Please try again.');
    return {...normalizeSettings(data),programs:normalizePrograms(data.programs),extras:normalizeExtras(data.extras),experiences:normalizeExperiences(data.experiences),slides:docs.map((d,i)=>normalizeSlide({...d.data(),id:records[i].id,visible:records[i].visible!==false}))};
  }
  function publishPublic(state,{includeExperiences=true,partial=false}={}){
    if(!document.getElementById('gatherRoot'))return;
    const slides=state.slides.filter(s=>s.visible!==false).map(s=>({...s,image:url(s.image,true),href:url(s.href)}));
    window.dispatchEvent(new CustomEvent('ua:gather-content',{detail:{...normalizeSettings(state),slides,programs:publicPrograms(state.programs),extras:publicExtras(state.extras),...(includeExperiences?{experiences:publicExperiences(state.experiences)}:{}),partial}}));
  }
  // Load community content immediately after the public manifest, separately from flyers.
  // The owner editor retains its strict all-records read.
  async function readPublic(){
    if(DEMO_MODE){publishPublic(await read());return;}
    const snap=await getDoc(manifest());
    if(!snap.exists()){publishPublic(clone(DEFAULTS));return;}
    const data=snap.data();
    window.dispatchEvent(new CustomEvent('ua:gather-experiences',{detail:publicExperiences(data.experiences)}));
    if(!Array.isArray(data.slides))throw Error('Gather configuration is unavailable.');
    const records=data.slides.filter(s=>validId(s.id)&&s.visible!==false).slice(0,LIMIT);
    const results=await Promise.allSettled(records.map(s=>getDoc(slideRef(s.id))));
    const slides=results.flatMap((r,i)=>r.status==='fulfilled'&&r.value.exists()?[normalizeSlide({...r.value.data(),id:records[i].id,visible:true})]:[]);
    publishPublic({...data,slides},{includeExperiences:false,partial:slides.length!==records.length});
  }
  async function readLinkedSchedule(){
    if(DEMO_MODE||!getDocs||!collection)return [];
    const [vis,give,events]=await Promise.allSettled([getDoc(doc(db,'pageContent','visibility')),getDoc(doc(db,'pageContent','give')),getDocs(collection(db,'events'))]);
    const visibility=vis.status==='fulfilled'&&vis.value.exists()?vis.value.data():{};
    if(visibility.__siteWide===false)return [];
    const rows=[];
    if(visibility.give!==false&&give.status==='fulfilled'&&give.value.exists()){
      const e=give.value.data().event;
      if(e&&e.enabled!==false&&e.date)rows.push({title:text(e.title,100)||'Community outreach',label:text(e.label,100)||'Outreach',date:text(e.date,10),time:text(e.startTime,5),location:e.locationEnabled?text(e.location,160):'',format:'inperson',href:url('give.html#giveFeaturedEvent'),action:'View outreach'});
    }
    if(visibility.events!==false&&events.status==='fulfilled'){
      events.value.forEach(s=>{const e=s.data();if(e.status==='published'&&(!e.pageMode||e.pageMode==='live')&&e.date)rows.push({title:text(e.title,100),label:text(e.kicker,100)||'Special gathering',date:text(e.date,10),time:text(e.time,5),location:[e.venue,e.city].filter(Boolean).join(', ').slice(0,160),format:format(e.format==='in-person'?'inperson':e.format),href:url('events.html'),action:'View event'});});
    }
    return rows;
  }
  if(document.getElementById('gatherRoot')){
    void readPublic().catch(err=>{console.error('[gather] public read failed',err);window.dispatchEvent(new CustomEvent('ua:gather-load-error'));});

  }
  function html(){
    return '<div id="gatherEditor" class="site-editor-welcome" style="margin:0"><div class="admin-panel-head"><div><strong>Gather page</strong><p class="admin-hint">Manage up to 10 announcement slides and the ministry experience introductions, schedules and direct links.</p></div><a class="admin-btn-ghost" href="'+esc(new URL('gather.html',base).href)+'" target="_blank" rel="noopener">Preview live page ↗</a></div><p id="gatherEditorStatus" role="status" aria-live="polite" class="admin-hint">Loading Gather…</p><div id="gatherEditorBody"></div></div>';
  }
  const status = message => { const el=panel?.querySelector('#gatherEditorStatus');if(el)el.textContent=message; };
  function programEditor(){
    draft.programs=normalizePrograms(draft.programs);
    selectedProgram=Math.min(selectedProgram,Math.max(0,draft.programs.length-1));
    const p=draft.programs[selectedProgram];
    const input=(name,label,kind='text',max=100)=>'<div class="booking-field"><label for="gp-'+name+'">'+label+'</label><input id="gp-'+name+'" data-program-field="'+name+'" type="'+kind+'" maxlength="'+max+'" value="'+esc(p[name]||'')+'"></div>';
    const linkEditor=(l,i)=>'<div class="booking-grid" style="border-top:1px solid #7775;padding:12px 0"><div class="booking-field"><label>Item title<input data-link-index="'+i+'" data-link-field="title" maxlength="100" value="'+esc(l.title)+'"></label></div><div class="booking-field"><label>Access<select data-link-index="'+i+'" data-link-field="kind"><option value="public"'+(l.kind==='public'?' selected':'')+'>Public direct link</option><option value="member"'+(l.kind==='member'?' selected':'')+'>Open My Assembly sign-in</option></select></label></div><div class="booking-field full"><label>Description<textarea data-link-index="'+i+'" data-link-field="description" maxlength="300" rows="2">'+esc(l.description)+'</textarea></label></div><div class="booking-field"><label>Button text<input data-link-index="'+i+'" data-link-field="action" maxlength="100" value="'+esc(l.action)+'"></label></div>'+(l.kind==='public'?'<div class="booking-field"><label>Destination URL<input data-link-index="'+i+'" data-link-field="href" maxlength="2048" value="'+esc(l.href)+'"></label></div>':'')+'<div class="booking-field"><button type="button" class="admin-btn-ghost" data-program-command="remove-link" data-link-index="'+i+'">Remove item</button></div></div>';
    return '<div style="margin-top:30px;border-top:1px solid #7775;padding-top:22px"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap"><strong>Gatherings &amp; Programs ('+draft.programs.length+'/'+PROGRAM_LIMIT+')</strong><button type="button" class="admin-btn-solid" data-program-command="add" '+(draft.programs.length>=PROGRAM_LIMIT?'disabled':'')+'>+ Add Program</button></div><div style="display:flex;gap:8px;overflow:auto;padding:14px 0">'+draft.programs.map((x,i)=>'<button type="button" class="admin-btn-ghost" data-program-index="'+i+'" aria-pressed="'+(i===selectedProgram)+'" style="flex:0 0 135px;white-space:normal;'+(i===selectedProgram?'outline:2px solid currentColor;':'')+'">'+esc(x.title||'Untitled')+(x.visible?'':' · Hidden')+'</button>').join('')+'</div>'+(p?'<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="admin-btn-ghost" data-program-command="up" '+(selectedProgram===0?'disabled':'')+'>← Move earlier</button><button type="button" class="admin-btn-ghost" data-program-command="down" '+(selectedProgram===draft.programs.length-1?'disabled':'')+'>Move later →</button><button type="button" class="admin-btn-ghost" data-program-command="delete">Remove program</button></div><div class="booking-grid" style="margin-top:16px">'+input('title','Program / gathering title')+input('subtitle','Category / subtitle')+'<div class="booking-field full"><label>Description<textarea data-program-field="description" maxlength="600" rows="3">'+esc(p.description)+'</textarea></label></div>'+input('image','Thumbnail image URL (optional)','text',2048)+'<div class="booking-field"><label>Click behavior<select data-program-field="mode"><option value="expand"'+(p.mode==='expand'?' selected':'')+'>Expand dropdown</option><option value="direct"'+(p.mode==='direct'?' selected':'')+'>Go directly to link</option></select></label></div>'+input('date','Date (Eastern)','date',10)+input('time','Start time (Eastern)','time',5)+input('location','Location or online format','text',160)+'<div class="booking-field"><label>Gathering format<select data-program-field="format"><option value=""'+(!p.format?' selected':'')+'>Not specified</option><option value="online"'+(p.format==='online'?' selected':'')+'>Online</option><option value="inperson"'+(p.format==='inperson'?' selected':'')+'>In person</option><option value="hybrid"'+(p.format==='hybrid'?' selected':'')+'>Hybrid</option></select></label></div><label class="booking-field full" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-program-field="visible" '+(p.visible?'checked':'')+'> Show program publicly</label>'+(p.mode==='direct'?input('href','Direct destination URL','text',2048)+input('action','Link label'):'')+'</div>'+(p.mode==='expand'?'<div style="margin-top:14px"><strong>Dropdown items</strong><p class="admin-hint">Use public links, or open My Assembly for private member resources. Never enter a private Zoom link here.</p>'+p.links.map(linkEditor).join('')+'<button type="button" class="admin-btn-ghost" data-program-command="add-link" '+(p.links.length>=LINK_LIMIT?'disabled':'')+'>+ Add dropdown item</button></div>':''):'<p class="admin-hint">No programs. The public directory will be hidden.</p>')+'</div>';
  }
  function extrasEditor(){
    draft.extras=normalizeExtras(draft.extras);
    const e=draft.extras;
    const input=(k,label,max=100)=>'<div class="booking-field"><label>'+label+'<input data-extra-field="'+k+'" maxlength="'+max+'" value="'+esc(e[k])+'"></label></div>';
    const flag=(k,label)=>'<label class="booking-field full" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-extra-field="'+k+'" '+(e[k]?'checked':'')+'> '+label+'</label>';
    const item=(list,i,key,label,max=100,area=false)=>'<div class="booking-field'+(area?' full':'')+'"><label>'+label+(area?'<textarea data-extra-list="'+list+'" data-extra-index="'+i+'" data-extra-key="'+key+'" maxlength="'+max+'" rows="3">'+esc(e[list][i][key])+'</textarea>':'<input data-extra-list="'+list+'" data-extra-index="'+i+'" data-extra-key="'+key+'" maxlength="'+max+'" value="'+esc(e[list][i][key])+'">')+'</label></div>';
    const rows=(list,fields,limit,addLabel)=>e[list].map((x,i)=>'<div class="booking-grid" style="margin:12px 0;border-top:1px solid #7775;padding-top:12px">'+fields.map(f=>item(list,i,...f)).join('')+'<div class="booking-field"><button type="button" class="admin-btn-ghost" data-extra-command="remove" data-extra-list-name="'+list+'" data-extra-index="'+i+'">Remove</button></div></div>').join('')+'<button type="button" class="admin-btn-ghost" data-extra-command="add" data-extra-list-name="'+list+'" '+(e[list].length>=limit?'disabled':'')+'>+ '+addLabel+'</button>';
    return '<div style="margin-top:30px;border-top:1px solid #7775;padding-top:22px"><strong>Additional Gather sections</strong><p class="admin-hint">Show or hide each section. These edits are published with Save changes.</p><div class="booking-grid" style="margin-top:16px">'+flag('weeklyEnabled','Show weekly / upcoming schedule')+input('weeklyTitle','Weekly schedule heading')+'</div><p class="admin-hint">The schedule uses dated Gather slides and programs, plus eligible published Give and Events information. Set each gathering format for the filters.</p><div class="booking-grid" style="margin-top:20px">'+flag('onlineEnabled','Show Beyond the Walls')+input('onlineTitle','Online section heading')+input('onlineImage','Online section image URL',2048)+'<div class="booking-field full"><label>Online section description<textarea data-extra-field="onlineDescription" maxlength="600" rows="3">'+esc(e.onlineDescription)+'</textarea></label></div></div>'+rows('onlineLinks',[['label','Button label'],['href','Public destination',2048]],4,'Add online button')+'<div class="booking-grid" style="margin-top:22px">'+flag('communityEnabled','Show Find Your Place')+input('communityTitle','Community section heading')+'</div>'+rows('communityItems',[['title','Card title'],['image','Image URL',2048],['href','Public destination',2048]],6,'Add community card')+'<div class="booking-grid" style="margin-top:22px">'+flag('faqEnabled','Show FAQs')+input('faqTitle','FAQ section heading')+'</div>'+rows('faqs',[['question','Question',180],['answer','Answer',1000,true]],10,'Add FAQ')+'</div>';
  }
  function experienceEditor(){
    draft.experiences=normalizeExperiences(draft.experiences);
    const e=draft.experiences;
    const field=(key,label,value,max=100,area=false,idx=-1)=>'<div class="booking-field'+(area?' full':'')+'"><label>'+label+(area?'<textarea':'<input')+' data-experience-field="'+key+'" data-experience-index="'+idx+'" maxlength="'+max+'"'+(area?' rows="3">'+esc(value)+'</textarea>':' value="'+esc(value)+'">')+'</label></div>';
    const link=(l,i,j)=>'<div class="booking-grid" style="border-top:1px solid #7775;padding:12px 0"><div class="booking-field"><label>Button label<input data-experience-link="label" data-experience-index="'+i+'" data-experience-link-index="'+j+'" maxlength="100" value="'+esc(l.label)+'"></label></div><div class="booking-field"><label>Access<select data-experience-link="kind" data-experience-index="'+i+'" data-experience-link-index="'+j+'"><option value="public"'+(l.kind==='public'?' selected':'')+'>Public link</option><option value="member"'+(l.kind==='member'?' selected':'')+'>My Assembly sign-in</option></select></label></div>'+(l.kind==='public'?'<div class="booking-field full"><label>Public destination URL<input data-experience-link="href" data-experience-index="'+i+'" data-experience-link-index="'+j+'" maxlength="2048" value="'+esc(l.href)+'"></label></div>':'')+'<button type="button" class="admin-btn-ghost" data-experience-command="remove-link" data-experience-index="'+i+'" data-experience-link-index="'+j+'">Remove button</button></div>';
    return '<div style="margin-top:30px;border-top:1px solid #7775;padding-top:22px"><strong>Ministry experiences ('+e.items.length+'/'+EXPERIENCE_LIMIT+')</strong><p class="admin-hint">Introduce each ministry, its purpose, participation details and links. Only enter public links; choose My Assembly for private resources.</p><div class="booking-grid">'+field('title','Section heading',e.title)+field('description','Introduction',e.description,600,true)+'</div>'+e.items.map((p,i)=>'<details style="border-top:1px solid #7775;padding:14px 0" open><summary style="cursor:pointer">'+esc(p.title||'Untitled')+(p.visible?'':' · Hidden')+'</summary><div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0"><button type="button" class="admin-btn-ghost" data-experience-command="up" data-experience-index="'+i+'" '+(i===0?'disabled':'')+'>Move earlier</button><button type="button" class="admin-btn-ghost" data-experience-command="down" data-experience-index="'+i+'" '+(i===e.items.length-1?'disabled':'')+'>Move later</button><button type="button" class="admin-btn-ghost" data-experience-command="remove" data-experience-index="'+i+'">Remove experience</button></div><div class="booking-grid">'+field('title','Title',p.title,100,false,i)+field('name','Full ministry name (optional)',p.name,140,false,i)+'<div class="booking-field"><label>Section<select data-experience-field="category" data-experience-index="'+i+'">'+[['gathering','Gatherings'],['community','Communities'],['education','Education']].map(([value,label])=>'<option value="'+value+'"'+(p.category===value?' selected':'')+'>'+label+'</option>').join('')+'</select></label></div>'+field('label','Format and cost label',p.label,100,false,i)+field('description','Purpose and description',p.description,1200,true,i)+field('audience','Who it is for',p.audience,600,true,i)+field('image','Image URL',p.image,2048,false,i)+'<div class="booking-field"><label>Image crop<select data-experience-field="imageAlign" data-experience-index="'+i+'">'+[['whole','Full image'],['left','Triptych left panel'],['center','Triptych center panel'],['right','Triptych right panel']].map(([value,label])=>'<option value="'+value+'"'+(p.imageAlign===value?' selected':'')+'>'+label+'</option>').join('')+'</select></label></div>'+field('activities','Activities (one per line)',p.activities,1200,true,i)+field('schedule','Schedule, location or meeting information (optional)',p.schedule,500,true,i)+'<label class="booking-field full" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-experience-field="visible" data-experience-index="'+i+'" '+(p.visible?'checked':'')+'> Show publicly</label></div>'+p.links.map((l,j)=>link(l,i,j)).join('')+'<button type="button" class="admin-btn-ghost" data-experience-command="add-link" data-experience-index="'+i+'" '+(p.links.length>=4?'disabled':'')+'>+ Add button</button></details>').join('')+'<button type="button" class="admin-btn-solid" data-experience-command="add" '+(e.items.length>=EXPERIENCE_LIMIT?'disabled':'')+'>+ Add ministry experience</button></div>';
  }
  function render(){
    if(!panel?.isConnected || !draft)return;
    const body=panel.querySelector('#gatherEditorBody');
    const s=draft.slides[selected];
    const card = s ? '<div class="booking-grid" style="margin-top:16px"><div class="booking-field full"><label for="gsTitle">Slide title / accessible name</label><textarea id="gsTitle" data-field="title" maxlength="100" rows="2">'+esc(s.title)+'</textarea></div><div class="booking-field"><label for="gsMode">Artwork layout</label><select id="gsMode" data-field="mode"><option value="flyer"'+(s.mode==='flyer'?' selected':'')+'>Full flyer (no text overlay)</option><option value="overlay"'+(s.mode==='overlay'?' selected':'')+'>Photo with text overlay</option></select></div><div class="booking-field"><label for="gsColor">Photo treatment</label><select id="gsColor" data-field="color"><option value="color"'+(s.color==='color'?' selected':'')+'>Original color</option><option value="mono"'+(s.color==='mono'?' selected':'')+'>Black & white</option></select></div><div class="booking-field"><label for="gsLabel">Small heading</label><input id="gsLabel" data-field="label" maxlength="100" value="'+esc(s.label)+'"></div><div class="booking-field"><label for="gsDetail">Artwork description</label><input id="gsDetail" data-field="detail" maxlength="240" value="'+esc(s.detail)+'"></div><div class="booking-field full"><label for="gsImage">Image URL</label><input id="gsImage" data-field="image" value="'+esc(s.image.startsWith('data:')?'':s.image)+'" placeholder="'+(s.image.startsWith('data:')?'Uploaded image selected':'https://… or assets/…')+'"><label for="gsUpload" style="margin-top:12px">Upload flyer (JPG, PNG, WebP)</label><input id="gsUpload" type="file" accept="image/jpeg,image/png,image/webp"><button type="button" class="admin-btn-ghost" data-command="clear-image" style="margin-top:8px;align-self:flex-start">Remove image</button></div><div class="booking-field full"><strong>Information beneath the slideshow</strong><p class="admin-hint">Leave any field blank to omit it. The artwork stays independent.</p></div><div class="booking-field full"><label for="gsDetailTitle">Event / information title</label><input id="gsDetailTitle" data-field="detailTitle" maxlength="100" value="'+esc(s.detailTitle||'')+'" placeholder="Defaults to slide title"></div><div class="booking-field full"><label for="gsDescription">Detailed description</label><textarea id="gsDescription" data-field="description" maxlength="600" rows="3">'+esc(s.description||'')+'</textarea></div><div class="booking-field"><label for="gsDate">Date (Eastern)</label><input id="gsDate" type="date" data-field="date" value="'+esc(s.date||'')+'"></div><div class="booking-field"><label for="gsTime">Time (Eastern)</label><input id="gsTime" type="time" data-field="time" value="'+esc(s.time||'')+'"></div><div class="booking-field"><label>Gathering format<select data-field="format"><option value=""'+(!s.format?' selected':'')+'>Not specified</option><option value="online"'+(s.format==='online'?' selected':'')+'>Online</option><option value="inperson"'+(s.format==='inperson'?' selected':'')+'>In person</option><option value="hybrid"'+(s.format==='hybrid'?' selected':'')+'>Hybrid</option></select></label></div><div class="booking-field full"><label for="gsLocation">Location or online format</label><input id="gsLocation" data-field="location" maxlength="160" value="'+esc(s.location||'')+'"></div><div class="booking-field"><label for="gsAction">Button text</label><input id="gsAction" data-field="action" maxlength="100" value="'+esc(s.action)+'"></div><div class="booking-field"><label for="gsHref">Click destination (optional)</label><input id="gsHref" data-field="href" maxlength="2048" value="'+esc(s.href)+'" placeholder="events.html or https://…"></div><label class="booking-field full" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-field="visible" '+(s.visible?'checked':'')+'> Show this slide publicly</label></div><div id="gsPreview" style="position:relative;overflow:hidden;aspect-ratio:16/9;background:#171717;color:#fff;margin-top:16px;border:1px solid #444"></div><p id="gsPreviewCaption" class="admin-hint" style="text-align:center;margin:10px 0 0"></p>' : '<p class="admin-hint">No slides. Add a flyer when you have an announcement.</p>';
    body.innerHTML='<div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap"><strong>'+draft.slides.length+' / '+LIMIT+' slides</strong><button type="button" class="admin-btn-solid" data-command="add" '+(draft.slides.length>=LIMIT?'disabled':'')+'>+ Add Slide</button></div><div style="display:flex;gap:8px;overflow:auto;padding:12px 0">'+draft.slides.map((item,i)=>'<button type="button" class="admin-btn-ghost" data-index="'+i+'" aria-pressed="'+(selected===i)+'" style="flex:0 0 124px;white-space:normal;'+(selected===i?'outline:2px solid currentColor;':'')+'"><span style="display:block;font-size:11px;opacity:.75">Slide '+(i+1)+(item.visible?'':' · Hidden')+'</span><span style="display:block;overflow-wrap:anywhere">'+esc(item.title.replace(/\n/g,' ')||'Untitled')+'</span></button>').join('')+'</div>'+(s?'<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="admin-btn-ghost" data-command="up" '+(selected===0?'disabled':'')+'>← Move earlier</button><button type="button" class="admin-btn-ghost" data-command="down" '+(selected===draft.slides.length-1?'disabled':'')+'>Move later →</button><button type="button" class="admin-btn-ghost" data-command="duplicate" '+(draft.slides.length>=LIMIT?'disabled':'')+'>Duplicate</button><button type="button" class="admin-btn-ghost" data-command="delete">Remove slide</button></div>':'')+card+experienceEditor()+'<div class="booking-grid" style="margin-top:22px"><label class="booking-field" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" data-setting="autoplay" '+(draft.autoplay?'checked':'')+'> Auto-advance slides</label><div class="booking-field"><label for="gsSeconds">Seconds per slide (3–30)</label><input id="gsSeconds" type="number" min="3" max="30" data-setting="seconds" value="'+draft.seconds+'"></div></div><p class="admin-hint" style="margin:12px 0">Saved content is public website content. Hidden slides are not displayed, but do not store private Zoom or member-only links here.</p><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px"><button type="button" class="admin-btn-solid" data-command="save">Save changes</button><button type="button" class="admin-btn-ghost" data-command="discard">Discard changes</button></div>';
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
    panel.querySelector('#gsPreviewCaption').textContent=[s.detailTitle||s.title.replace(/\n/g,' '),s.description||s.detail,s.date,s.time,s.location,s.action+(s.href?' ↗':'')].filter(Boolean).join(' · ');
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
    const e=normalizeExperiences(draft.experiences);
    for(const [i,p] of e.items.entries()){
      if(!p.title.trim())throw Error('Experience '+(i+1)+': enter a title.');
      if(p.image.trim()&&!url(p.image))throw Error('Experience '+(i+1)+': invalid image URL.');
      for(const l of p.links)if(!l.label.trim()||(l.kind==='public'&&!url(l.href)))throw Error('Experience '+(i+1)+': each button needs a label and valid public destination.');
    }
  }
  async function save(){
    validate();
    const next={...normalizeSettings(draft),revision:saved.revision+1,slides:draft.slides.map(normalizeSlide),programs:normalizePrograms(draft.programs),extras:normalizeExtras(draft.extras),experiences:normalizeExperiences(draft.experiences)};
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
        tx.set(manifest(),{revision:next.revision,autoplay:next.autoplay,seconds:next.seconds,programs:next.programs,extras:next.extras,experiences:next.experiences,slides:next.slides.map(s=>({id:s.id,visible:s.visible})),updatedAt:serverTimestamp()});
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
      const p=draft.programs[selectedProgram];
      if(el.dataset.programField&&p){p[el.dataset.programField]=el.type==='checkbox'?el.checked:el.value;changed();if(el.dataset.programField==='mode')render();}
      if(el.dataset.linkField&&p){const l=p.links[Number(el.dataset.linkIndex)];if(l){l[el.dataset.linkField]=el.value;if(el.dataset.linkField==='kind'){if(l.kind==='member')l.href='';render();}changed();}}
      if(el.dataset.extraField){draft.extras[el.dataset.extraField]=el.type==='checkbox'?el.checked:el.value;changed();}
      if(el.dataset.extraList){const item=draft.extras[el.dataset.extraList]?.[Number(el.dataset.extraIndex)];if(item){item[el.dataset.extraKey]=el.value;changed();}}
      if(el.dataset.experienceField){const i=Number(el.dataset.experienceIndex),p=i<0?draft.experiences:draft.experiences.items[i];if(p){p[el.dataset.experienceField]=el.type==='checkbox'?el.checked:el.value;changed();}}
      if(el.dataset.experienceLink){const l=draft.experiences.items[Number(el.dataset.experienceIndex)]?.links[Number(el.dataset.experienceLinkIndex)];if(l){l[el.dataset.experienceLink]=el.value;if(el.dataset.experienceLink==='kind'){if(l.kind==='member')l.href='';changed();render();}else changed();}}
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
      if(btn.dataset.programIndex!==undefined){selectedProgram=Number(btn.dataset.programIndex);render();return;}
      if(btn.dataset.programCommand){
        const list=draft.programs,p=list[selectedProgram],c=btn.dataset.programCommand;
        if(c==='add'&&list.length<PROGRAM_LIMIT){list.push(newProgram());selectedProgram=list.length-1;}
        else if(c==='delete'&&p){list.splice(selectedProgram,1);selectedProgram=Math.max(0,Math.min(selectedProgram,list.length-1));}
        else if(c==='up'&&selectedProgram>0){[list[selectedProgram-1],list[selectedProgram]]=[list[selectedProgram],list[selectedProgram-1]];selectedProgram--;}
        else if(c==='down'&&selectedProgram<list.length-1){[list[selectedProgram+1],list[selectedProgram]]=[list[selectedProgram],list[selectedProgram+1]];selectedProgram++;}
        else if(c==='add-link'&&p&&p.links.length<LINK_LIMIT)p.links.push({title:'New gathering',description:'',action:'View details',href:'',kind:'public'});
        else if(c==='remove-link'&&p)p.links.splice(Number(btn.dataset.linkIndex),1);
        else return;
        changed();render();return;
      }
      if(btn.dataset.extraCommand){
        const name=btn.dataset.extraListName,limits={onlineLinks:4,communityItems:6,faqs:10},list=draft.extras[name];
        if(!Array.isArray(list)||!limits[name])return;
        if(btn.dataset.extraCommand==='remove')list.splice(Number(btn.dataset.extraIndex),1);
        else if(btn.dataset.extraCommand==='add'&&list.length<limits[name])list.push(name==='onlineLinks'?{label:'New link',href:''}:name==='communityItems'?{title:'New opportunity',image:'',href:''}:{question:'New question',answer:''});
        else return;
        changed();render();return;
      }
      if(btn.dataset.experienceCommand){
        const items=draft.experiences.items,i=Number(btn.dataset.experienceIndex),p=items[i],c=btn.dataset.experienceCommand;
        if(c==='add'&&items.length<EXPERIENCE_LIMIT)items.push({id:crypto.randomUUID(),title:'New ministry experience',name:'',category:'community',label:'',description:'',audience:'',activities:'',image:'',imageAlign:'whole',schedule:'',visible:true,links:[]});
        else if(c==='remove'&&p)items.splice(i,1);
        else if(c==='up'&&p&&i>0)[items[i-1],items[i]]=[items[i],items[i-1]];
        else if(c==='down'&&p&&i<items.length-1)[items[i+1],items[i]]=[items[i],items[i+1]];
        else if(c==='add-link'&&p&&p.links.length<4)p.links.push({label:'Learn more',kind:'public',href:''});
        else if(c==='remove-link'&&p)p.links.splice(Number(btn.dataset.experienceLinkIndex),1);
        else return;
        changed();render();return;
      }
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
    try{const data=await read(true);if(seq!==serial||!mount.isConnected)return;saved=data;draft=clone(data);selected=0;selectedProgram=0;ready=true;render();status('Ready to edit.');}
    catch(err){if(seq!==serial||!mount.isConnected)return;status('Could not load Gather. Reopen the editor to retry.');console.error('[gather] owner read failed',err);}
  }
  return {html,populate};
}
