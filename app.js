/* global OrderBookClient */
'use strict';
const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const amount = n => n.toLocaleString('en-US');
const decimal = cents => (cents / 100).toFixed(2);
const money = cents => cents == null ? '—' : '$' + (cents / 100).toLocaleString('en-US', {minimumFractionDigits:2,maximumFractionDigits:2});
const compact = n => n < 100000 ? amount(n) : n.toLocaleString('en-US', {notation:'compact',maximumFractionDigits:1});
const signed = v => (v > 0 ? '+' : '') + v.toFixed(2) + '%';
let state, mode = 'connecting', side = 'buy', type = 'limit', chart = 'depth';
let busy = false, pointer = null, savedPrice = '99.98', noticeTimer, resetAction;

function show(message, error = false) {
  const notice = $('notice');
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4200);
}
function availability() {
  document.querySelectorAll('.controlled,[data-cancel]').forEach(el => {
    el.disabled = busy || mode === 'connecting' || (el.id === 'step' && state?.running);
  });
  if (state) preview();
}
async function send(command, done) {
  if (busy || mode === 'connecting') return;
  busy = true;
  availability();
  try {
    const result = await api.send(command);
    if (done) done(result);
  } catch (err) {
    show(err.message, true);
  } finally {
    busy = false;
    availability();
  }
}

function seriesPath(values) {
  const lo = Math.min(...values);
  const range = Math.max(1, Math.max(...values) - lo);
  return values.map((v,i) => (i ? 'L' : 'M') + 92 * i / (values.length-1) + ',' + (31 - 26*(v-lo)/range)).join('');
}
function summary() {
  const bid = state.bids[0]?.price, ask = state.asks[0]?.price;
  text('bid', money(bid));
  text('ask', money(ask));
  text('last', money(state.last));
  text('spread', bid && ask ? money(ask - bid) : '—');
  text('volume', compact(state.volume));
  const change = state.reference && state.last ? 100*(state.last/state.reference - 1) : 0;
  text('change', state.last ? signed(change) + ' since open' : 'No fills yet');
  $('change').className = 'num ' + (change < 0 ? 'sell' : 'buy');
  const stroke = change < 0 ? '#d54455' : '#008878';
  $('spark').innerHTML = state.history.length > 1
    ? '<path d="' + seriesPath(state.history) + '" fill="none" stroke="' + stroke + '" stroke-width="1.65" stroke-linejoin="round"/>' : '';
}

// Depth is the sum of shares at this price or better, independent of the
// order book table, which shows the size at a single price.
function cumulative(levels) {
  let total = 0;
  return levels.slice(0, 20).map(l => ({price:l.price,total:total += l.qty}));
}
function draw() {
  if (!state) return;
  const canvas = $('canvas'), ctx = canvas.getContext('2d');
  const {width:w, height:h} = canvas.getBoundingClientRect();
  if (w < 40 || h < 50) return;
  const scale = Math.min(devicePixelRatio || 1, 3);
  canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
  ctx.scale(scale,scale);
  const line = (x,y,a,b,color) => {
    ctx.strokeStyle = color; ctx.lineWidth=1; ctx.beginPath(); ctx.moveTo(x,y);ctx.lineTo(a,b);ctx.stroke();
  };
  const label = (s,x,y,align='left') => {
    ctx.font = '11px "Segoe UI", sans-serif'; ctx.fillStyle='#65758c';ctx.textAlign=align;ctx.fillText(s,x,y);
  };
  const depth = chart === 'depth';
  const bids = cumulative(state.bids), asks = cumulative(state.asks), all = bids.concat(asks);
  const values = state.history;
  $('tooltip').hidden = true;
  if (depth ? !all.length : !values.length) {
    label(depth ? 'Place a limit order to build market depth.' : 'Waiting for the first trade.',w/2,h/2,'center'); return;
  }
  let low = depth ? 0 : Math.min(...values), high = depth ? Math.max(...all.map(x => x.total)) : Math.max(...values);
  if (depth) high = Math.ceil(high / 4)*4;
  else { const pad = Math.max(2, Math.ceil((high-low)*0.15)); low -= pad; high += pad; }
  const left = depth ? 52 : 74, right=w-22, top=18, bottom=h-30;
  const y = n => bottom-(n-low)/(high-low)*(bottom-top);
  const xs = depth ? all.map(p=>p.price) : [];
  let min = depth ? Math.min(...xs) : 0, max = depth ? Math.max(...xs) : values.length-1;
  if (min === max) { min -= 1; max += 1; }
  const x = n => left+(right-left)*(n-min)/(max-min);
  for (let i=0;i<=4;i++) {
    const v = Math.round(low+(high-low)*i/4);
    label(depth ? compact(v) : money(v),left-10,y(v)+4,'right');
    line(left,y(v)+.5,right,y(v)+.5,'#e5ebf2');
  }
  const ticks = Math.max(1,Math.min(6,Math.floor((right-left)/(max > 999999 ? 91 : 69)),max-min));
  for (let i=0;i<=ticks;i++) {
    const v = Math.round(min+(max-min)*i/ticks);
    if (!depth && (v < 0 || v >= values.length)) continue;
    label(depth ? decimal(v) : '#'+(state.tradeCount-values.length+1+v),x(v),bottom+20,i===ticks?'right':i===0?'left':'center');
  }
  const area = (points,color,steps) => {
    if (!points.length) return;
    const gradient=ctx.createLinearGradient(0,top,0,bottom);
    gradient.addColorStop(0,color+'50'); gradient.addColorStop(1,color+'0a');
    const path = new Path2D();
    const start=points[0], end=points[points.length-1];
    if (steps) {path.moveTo(start[0],bottom);path.lineTo(...start);}
    else path.moveTo(...start);
    for(let i=1;i<points.length;i++) {
      if (steps) path.lineTo(points[i][0],points[i-1][1]);
      path.lineTo(...points[i]);
    }
    ctx.lineWidth=2; ctx.lineJoin='round';ctx.strokeStyle=color;ctx.stroke(path);
    path.lineTo(end[0],bottom); path.lineTo(start[0],bottom); path.closePath();
    ctx.fillStyle=gradient;ctx.fill(path);
    if (points.length === 1 || !steps) {
      ctx.beginPath();ctx.arc(end[0],end[1],3.5,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
    }
  };
  if (depth) {
    area(bids.map(b => [x(b.price),y(b.total)]),'#0a9c81',true);
    area(asks.map(b => [x(b.price),y(b.total)]),'#eb5366',true);
  } else area(values.map((p,i)=>[x(i),y(p)]),'#315de5',false);
  if (!pointer) return;
  let px,py,description;
  if (depth) {
    const level=all.reduce((a,b)=>Math.abs(x(a.price)-pointer.x)<=Math.abs(x(b.price)-pointer.x)?a:b);
    px=x(level.price); py=y(level.total);
    description=(bids.includes(level)?'Bids ≥ ':'Asks ≤ ')+money(level.price)+'\n'+amount(level.total)+' cumulative shares';
  } else {
    const i=Math.max(0,Math.min(values.length-1,Math.round(min+(pointer.x-left)*(max-min)/(right-left))));
    px=x(i);py=y(values[i]);description='Fill #'+(state.tradeCount-values.length+i+1)+'  '+money(values[i]);
  }
  ctx.setLineDash([3,3]);line(px,top,px,bottom,'#7788a7');ctx.setLineDash([]);
  ctx.fillStyle='#192c51';ctx.beginPath();ctx.arc(px,py,4,0,Math.PI*2);ctx.fill();
  const tip=$('tooltip');tip.textContent=description;tip.hidden=false;
  tip.style.left=Math.max(0,px+tip.offsetWidth+12>w?px-tip.offsetWidth-10:px+10)+'px';
  tip.style.top=Math.min(h-tip.offsetHeight,Math.max(0,py-24))+'px';
}
function selectChart(view) {
  chart = view;
  const isDepth = chart === 'depth';
  text('plot-title', isDepth ? 'Market depth' : 'Trade price');
  $('canvas').setAttribute('aria-label',isDepth ? 'Cumulative shares by price, up to 20 levels per side' : 'Last 120 execution prices by fill number');
  // Pointer users get a price-specific tooltip rendered by draw().
  $('legend').hidden = !isDepth;
  ['depth','history'].forEach(id => $(id).setAttribute('aria-pressed', id === chart));
  draw();
}
function book() {
  const bids=state.bids.slice(0,8), asks=state.asks.slice(0,8);
  const max=Math.max(1,...bids.concat(asks).map(l=>l.qty));
  const total=levels=>levels.reduce((n,l)=>n+l.qty,0);
  const bidSize=total(bids), size=bidSize+total(asks), share=size ? Math.round(100*bidSize/size) : 0;
  const rows=(levels,bid)=>levels.map(l=>{
    const qty='<span>'+compact(l.qty)+'</span>';
    const price='<strong class="'+(bid?'buy':'sell')+'">'+decimal(l.price)+'</strong>';
    return '<button class="row num" data-price="'+l.price+'" style="--fill:'+100*l.qty/max+'%" title="'+l.count+' order(s), '+amount(l.qty)+' shares. Set limit to '+money(l.price)+'">'+(bid?qty+price:price+qty)+'</button>';
  }).join('') || '<div class="empty-level">No '+(bid?'bids':'asks')+'</div>';
  // Keep keyboard focus on the same price across market updates.
  const focus=document.activeElement?.dataset?.price;
  $('bids').innerHTML=rows(bids,true);$('asks').innerHTML=rows(asks,false);
  if (focus) document.querySelector('[data-price="'+Number(focus)+'"]')?.focus({preventScroll:true});
  text('bid-pct',size ? 'Bids '+share+'%' : 'No bids');
  text('ask-pct',size ? 100-share+'% asks' : 'No asks');
  $('share').parentElement.style.visibility=size?'visible':'hidden';
  $('share').style.width=share+'%';
  text('trade-count',compact(state.tradeCount)+' fills');
  $('trades').innerHTML=state.trades.slice(0,10).map(t=>
    '<div class="trade" title="Maker #'+t.makerId+' · Taker #'+t.takerId+'"><span>#'+t.seq+'</span><strong class="'+t.side+'"><i aria-label="'+t.side+'">'+(t.side==='buy'?'▲':'▼')+'</i>'+decimal(t.price)+'</strong><span>'+compact(t.qty)+'</span></div>'
  ).join('') || '<div class="empty-level">No trades</div>';
  text('order-count',state.orders.length);
  const orders=state.orders.slice().reverse().map(o=>
    '<div class="resting"><div><b class="'+o.side+'">'+(o.side==='buy'?'Buy':'Sell')+' '+amount(o.qty)+'</b> at '+money(o.price)+'<small>#'+o.id+' · '+amount(o.original-o.qty)+' of '+amount(o.original)+' filled</small></div><button data-cancel="'+o.id+'" aria-label="Cancel order '+o.id+'">Cancel</button></div>'
  ).join('') || '<div class="placeholder"><svg><use href="#i-tray"/></svg><b>No resting orders</b>Buy below the best ask or sell above the best bid to join the queue.</div>';
  if ($('orders').innerHTML !== orders) $('orders').innerHTML=orders;
}
function readTicket() {
  const q=$('qty').value.trim();
  const p=$('price').value.trim();
  const qty=/^\d+$/.test(q) ? Number(q) : 0;
  const price=/^\d+(?:\.\d{1,2})?$/.test(p) ? Math.round(Number(p)*100) : 0;
  const badQty=qty<1 || qty>1000000;
  const badPrice=type==='limit' && (price<1 || price>100000000);
  return {qty,price,badQty,badPrice};
}
function preview() {
  if (!state) return;
  const {qty,price,badQty,badPrice}=readTicket();
  const limit=type==='limit';
  $('qty').setAttribute('aria-invalid',badQty);
  $('price').setAttribute('aria-invalid',badPrice);
  $('submit').disabled=busy || mode==='connecting' || badQty || badPrice;
  document.querySelectorAll('[data-qty]').forEach(el=>el.setAttribute('aria-pressed',Number(el.dataset.qty)===qty));
  $('impact').classList.toggle('error',badQty || badPrice);
  text('estimate-label',limit?'Limit value':'Est. execution value');
  if (badPrice || badQty) {
    text('estimate','—');
    text('impact',badPrice?'Enter $0.01 to $1,000,000 with up to two decimals.':'Use 1 to 1,000,000 whole shares.');
    return;
  }
  const levels = side==='buy'?state.asks:state.bids;
  let left=qty, value=0;
  for (const level of levels) {
    if (!left || (limit && (side==='buy'?level.price>price:level.price<price))) break;
    const take=Math.min(left,level.qty);
    left-=take;value+=take*level.price;
  }
  text('estimate',money(limit ? price*qty : value));
  text('impact','Est. fill '+amount(qty-left)+' / '+amount(qty)+(left?' · '+amount(left)+(limit?' queued':' canceled'):''));
}
function choose(newSide,newType,autoPrice) {
  side=newSide;
  if (type==='limit') savedPrice=$('price').value;
  type=newType;
  if (autoPrice) savedPrice=decimal(autoPrice);
  $('price').disabled=type==='market';
  $('price').value=type==='market'?'Best available':savedPrice;
  text('tif',type==='limit'?'Good till canceled':'Immediate or cancel');
  ['buy','sell','limit','market'].forEach(k=>$(k).setAttribute('aria-pressed',k===side||k===type));
  $('submit').dataset.side=side;
  text('submit',(side==='buy'?'Buy':'Sell')+' NOVA');
  preview();
}
function render(snapshot,source) {
  state=snapshot; mode=source;
  text('run-label',state.running?'Pause market':'Play market');
  $('run-symbol').setAttribute('href',state.running?'#i-pause':'#i-play');
  text('account',mode==='live'?'Shared session':mode==='local'?'Local session':'Connecting');
  text('status',$('account').textContent+' · '+(state.running?'Playing':'Paused'));
  $('status').classList.toggle('active',state.running);
  text('event','Event '+amount(state.seq));
  summary();draw();book();availability();
}
$('ticket').onsubmit=e=>{
  e.preventDefault();
  const {qty,price,badQty,badPrice}=readTicket();
  if (badPrice || badQty) return;
  const order={action:'order',type,side,qty};
  if (type==='limit') order.price=price;
  send(order,result=>{
    const {id,filled,remaining,canceled,fills}=result;
    const cost=fills.reduce((a,t)=>a+t.qty*t.price,0);
    const parts=['Order #'+id];
    if (filled) parts.push(amount(filled)+' filled at '+money(cost/filled)+' avg.');
    if (remaining) parts.push(amount(remaining)+' resting');
    if (canceled) parts.push(amount(canceled)+' canceled');
    show(parts.join(' · '));
  });
};
for(const id of ['price','qty']) $(id).oninput=preview;
for(const id of ['buy','sell']) $(id).onclick=()=>choose(id,type,(id==='buy'?state?.bids:state?.asks)?.[0]?.price);
for(const id of ['market','limit']) $(id).onclick=()=>choose(side,id);
for(const id of ['depth','history']) $(id).onclick=()=>selectChart(id);
document.querySelector('.quick').onclick=e=>{
  if (e.target.dataset.qty) { $('qty').value=e.target.dataset.qty;preview(); }
};
document.querySelector('.book').onclick=e=>{
  const row=e.target.closest('[data-price]');
  if (row) { choose(side,'limit',Number(row.dataset.price));$('price').focus(); }
};
$('orders').onclick=e=>{
  const id=Number(e.target.dataset.cancel);
  if (id) send({action:'cancel',id},()=>show('Order #'+id+' canceled.'));
};
$('run').onclick=()=>send({action:'run',running:!state.running});
$('step').onclick=()=>send({action:'step'});
$('guide').onclick=()=>$('help').showModal();
$('close').onclick=()=>$('help').close();
function confirmAction(action) {
  $('help').close();resetAction=action;
  text('confirm-title',action==='reset'?'Reset the market?':'Empty the market?');
  text('confirm-text','This clears open orders and trades'+(mode==='live'?' for every connected tab':'')+(action==='reset'?' and restores the initial market.':' and leaves an empty order book.'));
  text('yes',action==='reset'?'Reset':'Clear book');
  $('confirm').showModal();
}
$('clear').onclick=()=>confirmAction('clear');
$('reset').onclick=()=>confirmAction('reset');
$('no').onclick=()=>$('confirm').close();
$('yes').onclick=()=>{
  $('confirm').close();
  send({action:resetAction},()=>{
    $('qty').value='25';choose('buy','limit',state.bids[0]?.price||10000);
    selectChart('depth');show(resetAction==='reset'?'Initial market restored.':'Empty book ready.');
  });
};
$('canvas').onpointermove=e=>{pointer={x:e.offsetX,y:e.offsetY};draw();};
$('canvas').onpointerleave=()=>{pointer=null;draw();};
new ResizeObserver(draw).observe($('plot'));
availability();selectChart('depth');
const api=OrderBookClient.connect(render);

