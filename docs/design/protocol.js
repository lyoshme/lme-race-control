// Демонстрация одного этапа. Только вымышленные значения из этого файла идут в разметку.
const $ = id => document.getElementById(id)
const teams = ['Север', 'Вектор', 'Стрела', 'Волга']
const colors = ['#41a7e8','#f57b46','#ab7ce0','#37b18c']
const startingOrder = [
  ['07','Михаил Орлов',0], ['93','Никита Александровский',1],
  ['21','Алина Морозова',2], ['19','Денис Ким',3],
  ['17','Александр Рождественский-Соколов',null], ['24','Артём Громов',1],
  ['11','Егор Лебедев',2], ['105','Яна Соколова',3]
].map(([id,name,team]) => ({id,name,team}))
const scale = [25,18,15,12,10,8,6,4]
const labels = {pole:'Поул',lap:'Лучший круг'}
const headings = {drivers:'Личный зачёт',teams:'Командный зачёт',race:'Кубок открытия',edit:'Финишный порядок',check:'Проверка результатов'}
const compact = matchMedia('(max-width:44rem)')
const wide = matchMedia('(min-width:60.001rem)')
for(const query of [compact,wide]) query.onchange=()=>{if(view!=='home') render()}
const initial = {order:startingOrder,pole:'07',lap:'21'}
let saved = initial, state = saved, view, expanded = '', picking
const editing = () => ['edit','check'].includes(view)
const sum = list => list.reduce((acc,row)=>acc+row.points,0)
const team = i => i === null ? 'Без команды' :
  '<span class="dot" style="background:'+colors[i]+'"></span>'+teams[i]
const arrow = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>'
function results(){
  return state.order.map((p,i)=>{
    const extras = Object.keys(labels).filter(key=>state[key]===p.id).map(key=>labels[key])
    return {...p,place:i+1,points:scale[i]+extras.length,extras}
  })
}
function show(next){
  const first = !view
  view = next
  expanded = ''
  $('catalog').hidden = next !== 'home'
  $('event').hidden = next === 'home'
  $('notice').replaceChildren()
  if(next === 'home'){
    if(!first) document.querySelector('#catalog h1').focus({preventScroll:true})
    $('podium').innerHTML=results().slice(0,3).map(({place,name,points,id})=>
      `<li><strong>${place}</strong><span>№${id}</span><b>${name}</b><strong>${points}</strong></li>`).join('')
  } else {
    render()
    $('heading').focus({preventScroll:true})
  }
  window.scrollTo(0,0)
}
function render(){
  const rows = results()
  const byTeam = view === 'teams'
  const edit = view === 'edit'
  const season = view === 'drivers'
  $('edit').hidden = editing()
  $('return').hidden = editing()
  document.querySelector('nav').hidden = editing()
  document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===view)))
  $('heading').textContent = headings[view]
  $('count').textContent = byTeam ? '4 команды' : '8 пилотов'
  $('hint').textContent = edit ? 'Нажмите на имя, чтобы изменить место или бонусы.' :
    byTeam ? 'Личные очки пилотов без команды сюда не входят.' :
    view==='check' ? 'Проверьте места и бонусы перед сохранением.' : 'Нажмите на имя, чтобы сверить начисление за этап.'
  const summary = Object.keys(labels).map(key=>
    `<button data-picker="${key}">${labels[key]} · ${state[key] ? '№'+state[key] : 'Не назначен'}</button>`).join('')
  let html = edit ? '<div id="summary">'+summary+'</div>' : ''
  html += `<table aria-labelledby="heading"><thead><tr><th scope="col" aria-label="Место">Поз.</th>
    <th scope="col">${byTeam?'Команда':'Пилот'}</th>
    ${byTeam ? '' : '<th scope="col" class="team">Команда</th>'}
    ${season ? '<th scope="col" class="stat">Победы</th><th scope="col" class="stat">Подиумы</th>':''}
    <th scope="col" class="score">Очки</th></tr></thead><tbody>`
  if(byTeam){
    const standings = teams.map((name,i)=>{
      const members = rows.filter(r=>r.team===i)
      return {i,members,points:sum(members)}
    }).sort((a,b)=>b.points-a.points || a.members[0].place-b.members[0].place)
    standings.forEach(({i,members,points},j)=>{
      html += `<tr><td>${j+1}</td><td><b>${team(i)}</b><small>${members.map(r=>'№'+r.id+' · '+r.points).join(' / ')}</small></td><td class="score">${points}</td></tr>`
    })
  } else {
    if(season) rows.sort((a,b)=>b.points-a.points || a.place-b.place)
    rows.forEach(({id,name,team:t,place,points,extras},idx)=>{
      const open = expanded===id
      const flags = extras.concat(t===null?['Только личный зачёт']:[])
      html += `<tr class="${open?'open':''}"><td>${idx+1}</td>
        <td><button class="driver" data-id="${id}" aria-expanded="${open}">
          <span class="plate">${id}</span>
          <span><span class="name">${name}</span><small class="mobile">№${id} · ${team(t)}</small>
          ${flags.length?'<small>'+flags.join(' · ')+'</small>':''}</span>${arrow}
        </button></td><td class="team">${team(t)}</td>
        ${season?`<td class="stat">${+(place===1)}</td><td class="stat">${+(place<=3)}</td>`:''}
        <td class="score">${points}</td></tr>`
      if(open){
        const position = rows.map((r,i)=>`<option ${i+1===place?'selected':''}>${i+1}</option>`).join('')
        const changes = Object.keys(labels).map(k=>
          `<button data-bonus="${k}" aria-pressed="${state[k]===id}">${labels[k]} +1${state[k]===id?' · выбран':''}</button>`).join('')
        const details = `Кубок открытия · ${place}-е место · ${scale[place-1]} за финиш${extras.map(e=>' + 1 за '+e.toLowerCase()).join('')}${extras.length?' = '+points:''}. ${t===null?'Команда не получает очков.':'Команда «'+teams[t]+'» получает '+points+'.'}`
        html += `<tr class="detail"><td colspan="${compact.matches?3:season && wide.matches?6:4}">${edit?
          '<div class="bar options"><label>Место<select id="position">'+position+'</select></label>'+changes+'</div>':details}</td></tr>`
      }
    })
  }
  $('board').innerHTML = html+'</tbody></table>'
  $('actions').innerHTML = editing() ?
    `<p>Пилотам · ${sum(rows)} &nbsp; Командам · ${sum(rows.filter(r=>r.team!==null))}</p>
    <button id="back">${edit?'Отменить правки':'К порядку'}</button>
    <button class="primary" id="next">${edit?'Проверить':'Сохранить в макете'}</button>` : ''
  if(editing()){
    $('back').onclick=()=>{if(edit) state=saved; show(edit?'race':'edit')}
    $('next').onclick=()=>{if(!edit) saved=state; show(edit?'check':'race')}
  }
  if($('position')) $('position').onchange=e=>{
    const order = [...state.order]
    const from = order.findIndex(p=>p.id===expanded)
    const to = Number(e.target.value)-1
    order.splice(to,0,order.splice(from,1)[0])
    update({order},'№'+expanded+' занимает место '+(to+1), '#position')
  }
}
function update(patch,message,selector){
  const before = state
  state = {...state,...patch}
  render()
  const focus = ()=>{
    const target = document.querySelector(selector) || document.querySelector('[data-id="'+expanded+'"]')
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
  }
  focus()
  const undo = document.createElement('button')
  undo.textContent='Отменить'
  undo.onclick=()=>{
    state=before
    render()
    $('notice').replaceChildren()
    $('status').textContent='Изменение отменено'
    focus()
  }
  $('notice').replaceChildren(message,undo)
}
function assign(key,id,selector){
  const previous = state[key]
  const message = labels[key]+(id ? (previous?' перенесён с №'+previous+' на №':' назначен №')+id:' снят')
  if(id!==previous) update({[key]:id},message,selector)
}
function matches(){
  const q = $('search').value.toLowerCase().trim().replace('№','')
  $('matches').innerHTML = state.order.filter(p=>(p.id+' '+p.name).toLowerCase().includes(q))
    .map(p=>`<button data-pick="${p.id}">№${p.id} · ${p.name}</button>`).join('') || '<p>Пилот не найден</p>'
}
function choose(id){
  $('picker').close()
  assign(picking,id,'[data-picker="'+picking+'"]')
}
$('matches').onclick=e=>{if(e.target.dataset.pick) choose(e.target.dataset.pick)}
$('clear').onclick=()=>choose(null)
$('close').onclick=()=>$('picker').close()
$('search').oninput=matches
$('board').onclick=e=>{
  const button = e.target.closest('button')
  if(!button) return
  const {id,bonus,picker} = button.dataset
  if(picker){
    button.focus()
    picking=picker
    $('bonus').textContent=labels[picking]
    $('search').value=''
    matches()
    $('picker').showModal()
  }
  if(id){
    expanded=expanded===id?'':id
    render()
    document.querySelector('[data-id="'+id+'"]').focus({preventScroll:true})
  }
  if(bonus) assign(bonus,state[bonus]===expanded?null:expanded,'[data-bonus="'+bonus+'"]')
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{
  view=b.dataset.view
  expanded=''
  render()
})
$('theme').onclick=()=>{
  const root=document.documentElement
  const light=root.dataset.theme==='dark'
  root.dataset.theme=light?'light':'dark'
  $('theme').textContent=light?'Тёмная тема':'Светлая тема'
}
$('reset').onclick=()=>{
  state=saved=initial
  $('draft').hidden=true
  $('title').value=''
  show('home')
}
$('home').onclick=$('return').onclick=()=>{
  if(editing() && state!==saved && !confirm('Отменить правки этапа?')) return
  state=saved
  show('home')
}
$('create').onclick=()=>{ $('create').focus(); $('new').showModal() }
$('cancel').onclick=()=>$('new').close()
$('form').onsubmit=e=>{
  e.preventDefault()
  $('draft').querySelector('h2').textContent=$('title').value.trim()
  $('draft').hidden=false
  $('new').close()
  $('status').textContent='Черновик создан'
}
$('watch').onclick=()=>show('drivers')
$('manage').onclick=$('edit').onclick=()=>show('edit')
show('home')
$('protocol').onclick=()=>show('race')
$('search').onkeydown=event=>{
  if(event.key==='Escape'){
    event.preventDefault()
    $('picker').close()
  }
}
