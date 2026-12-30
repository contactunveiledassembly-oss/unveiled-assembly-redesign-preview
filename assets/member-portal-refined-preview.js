(()=>{
"use strict";
const $=id=>document.getElementById(id);
const states=['Alabama','Alaska','Arizona','Arkansas','California','Colorado','Connecticut','Delaware','District of Columbia','Florida','Georgia','Hawaii','Idaho','Illinois','Indiana','Iowa','Kansas','Kentucky','Louisiana','Maine','Maryland','Massachusetts','Michigan','Minnesota','Mississippi','Missouri','Montana','Nebraska','Nevada','New Hampshire','New Jersey','New Mexico','New York','North Carolina','North Dakota','Ohio','Oklahoma','Oregon','Pennsylvania','Rhode Island','South Carolina','South Dakota','Tennessee','Texas','Utah','Vermont','Virginia','Washington','West Virginia','Wisconsin','Wyoming'];
$('mpState').replaceChildren(...states.map(s=>new Option(s,s,s==='Georgia',s==='Georgia')));
let name='Maya Johnson',state='Georgia',city='Macon',member=true,timer;
function toast(text){const t=$('apToast');t.textContent=text;t.classList.add('show');clearTimeout(timer);timer=setTimeout(()=>t.classList.remove('show'),3000)}
function render(){
 $('mpOwnerName').textContent=name;
 $('mpOwnerLocation').textContent=[city,state].filter(Boolean).join(', ');
 $('mpMembershipStatus').textContent=member?'Member':'Not joined';
 $('mpMembershipButton').textContent=member?'Leave preview community':'Rejoin preview community';
 $('mpHomeGroupStatus').textContent=member?'Member · Upcoming meeting date to be announced':'No active H.E.R. membership';
 $('mpCommunityEmail').disabled=!member;$('mpCommunitySMS').disabled=!member;
 const email=$('mpCommunityEmail').getAttribute('aria-pressed')==='true',sms=$('mpCommunitySMS').getAttribute('aria-pressed')==='true';
 const roster=$('mpOwnerCommunity');roster.replaceChildren();
 const p=document.createElement('p');p.textContent=member?name+' · '+[city,state].filter(Boolean).join(', ')+' · Email '+(email?'on':'off')+' · SMS '+(sms?'on':'off'):'No active sample H.E.R. membership.';roster.append(p);
 const loc=$('mpOwnerLocationStats');loc.replaceChildren();
 const counts=new Map();[state,'Georgia','Texas'].forEach(s=>counts.set(s,(counts.get(s)||0)+1));
 const summary=document.createElement('p');summary.textContent='3 sample accounts · '+counts.size+' represented states';loc.append(summary);
 [...counts].sort((a,b)=>b[1]-a[1]).forEach(([s,c])=>{const row=document.createElement('p');row.textContent=s+' · '+c;loc.append(row)});
}
function dialog(content){$('mpDialogContent').innerHTML=content;$('mpDetailDialog').showModal()}
$('mpMembershipButton').addEventListener('click',()=>{member=!member;render();toast(member?'Rejoined the sample community.':'Left the sample community. No live membership changed.')});
['mpCommunityEmail','mpCommunitySMS'].forEach(id=>$(id).addEventListener('click',()=>queueMicrotask(render)));
$('mpSaveProfile').addEventListener('click',()=>{const next=$('mpName').value.trim();if(!next){toast('Enter a name.');return}name=next;state=$('mpState').value;city=$('mpCity').value.trim();render();document.querySelector('[data-member-panel="overview"] h1').textContent='Welcome back, '+name.split(' ')[0]+'.';document.querySelector('[data-prototype-view="member"] .ap-sidebar-head strong').textContent=name;toast('Sample profile updated, including owner location. No real data saved.')});
document.addEventListener('click',e=>{
if(e.target.closest('[data-open-classroom]'))dialog('<span class="ap-kicker">Classroom · sample only</span><h2>Discernment</h2><p>The Ability to See Clearly</p><p>Classroom overview · Enrolled</p><ul><li>Sessions and private Zoom access</li><li>Preparation checklist</li><li>Notes and study resources</li><li>Private questions and class announcements</li></ul><p>The existing live classroom remains unchanged. This illustrates the entry point from My Learning.</p>');
const r=e.target.closest('[data-open-resource]');if(r)dialog(r.dataset.openResource==='guide'?'<span class="ap-kicker">Sample study resource</span><h2>Discernment preparation guide</h2><p>Before class: review the assigned scripture, identify questions, and bring notes for discussion.</p><p>Fictional preview only; no actual class PDF is available here.</p>':'<span class="ap-kicker">Sample recording</span><h2>Foundations of Faith</h2><p>Example resource available through the member library. No actual recording is included in this design preview.</p>');
if(e.target.closest('[data-open-submissions]'))dialog('<span class="ap-kicker">My submissions</span><h2>Prayer requests &amp; testimonies</h2><p>No sample submissions yet. Public prayer requests and testimonies do not require an account.</p><a href="prayer.html" class="ap-secondary">Visit Prayer ↗</a>');
});
render();
})();