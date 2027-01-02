window.initGoldbotDrawings = function(chart, series, symbol = "XAUUSD") {
  const host = document.getElementById('candles');
  if (host.dataset.drawingsReady) return;
  host.dataset.drawingsReady = 'true';

  const ns = 'http://www.w3.org/2000/svg';
  const scale = chart.timeScale();
  const toolbar = document.createElement('div');
  toolbar.className = 'drawing-toolbar';
  host.before(toolbar);

  const layer = document.createElementNS(ns,'svg');
  layer.classList.add('drawing-svg');
  host.append(layer);

  // Normal mode frees the price coordinate, but Lightweight Charts 4 still rounds time to a bar.
  const crosshair = document.createElement('div');
  crosshair.className = 'plot-crosshair';
  crosshair.hidden = true;
  crosshair.setAttribute('aria-hidden', 'true');
  const [crossVertical, crossHorizontal, crossPrice, crossTime] =
    ['vertical','horizontal','price','time'].map(name => {
      const node = document.createElement('span');
      node.className = 'plot-crosshair-' + name;
      crosshair.append(node);
      return node;
    });
  host.append(crosshair);
  chart.applyOptions({ crosshair: {
    vertLine: { visible: false, labelVisible: false },
    horzLine: { visible: false, labelVisible: false }
  } });
  const dateFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  let cursor = null;
  let cursorDirty = false;
  let touch = null;
  let touchTimer;

  function setCursor(event) {
    cursor = event ? { x:event.clientX, y:event.clientY } : null;
    cursorDirty = true;
  }

  function endTouch() {
    clearTimeout(touchTimer);
    touch = null;
    setCursor(null);
  }

  host.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return;
    endTouch();
    if (!event.isPrimary || event.target.closest('.drawing-hit')) return;
    touch = { id:event.pointerId, x:event.clientX, y:event.clientY, held:false };
    touchTimer = setTimeout(() => {
      touch.held = true;
      setCursor(event);
    }, 300);
  }, { capture:true, passive:true });

  host.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') {
      setCursor(event);
      return;
    }
    if (touch?.id !== event.pointerId) return;
    if (touch.held) setCursor(event);
    else if (Math.hypot(event.clientX-touch.x,event.clientY-touch.y) > 8) endTouch();
  }, { capture:true, passive:true });

  host.addEventListener('pointerleave', () => setCursor(null));
  for (const event of ['pointerup','pointercancel']) {
    host.addEventListener(event, event => {
      if (touch?.id === event.pointerId) endTouch();
    }, { capture:true, passive:true });
  }

  let mode = 'cursor';
  let first = null;
  let hover = null;
  let selected = null;
  let drag = null;
  const storageKey = 'goldbot-drawings-' + symbol + '-v1';
  let drawings = [];
  let data = series.data();
  let dirty = true;
  let previousViewport;
  let shapeIndex = 0;
  series.subscribeDataChanged(() => {
    data = series.data();
    dirty = true;
  });

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) {
      drawings = saved.filter(d =>
        d && ['horizontal','vertical','trend','rectangle','long','short'].includes(d.type) &&
        Number.isFinite(d.a?.time) &&
        Number.isFinite(d.a?.price) &&
        (['horizontal','vertical'].includes(d.type) ||
          (Number.isFinite(d.b?.time) && Number.isFinite(d.b?.price))) &&
        (!['long','short'].includes(d.type) || Number.isFinite(d.target))
      );
    }
  } catch (e) {
    console.warn('Drawing restore failed', e);
  }

  function saveDrawings() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(drawings));
    } catch (e) {
      console.warn('Drawing save failed', e);
    }
  }

  const tools = [
    ['cursor','Cursor','M4 3L19 12L12 14L9 21Z'],
    ['horizontal','Horizontal line','M3 12H21'],
    ['vertical','Vertical line','M12 3V21'],
    ['trend','Trend line','M4 20L20 4'],
    ['rectangle','Rectangle','M4 5H20V19H4Z'],
    ['long','Long position','L'],
    ['short','Short position','S'],
    ['clear','Clear drawings','M4 6H20M9 6V3H15V6M6 6L7 21H17L18 6']
  ];

  function selectMode(next) {
    dirty = true;
    mode = next;
    layer.classList.toggle('is-editable', mode === 'cursor');
    first = hover = null;
    toolbar.querySelectorAll('button').forEach(b =>
      b.setAttribute('aria-pressed',String(b.dataset.tool === mode)));
    host.style.cursor = mode === 'cursor' ? '' : 'crosshair';
  }

  tools.forEach(([id,title,path]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.tool = id;
    b.title = title;
    b.setAttribute('aria-label',title);
    if (id === 'long' || id === 'short') {
      b.textContent = path;
    } else {
      b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="'+path+'"/></svg>';
    }
    b.onclick = () => {
      if (id === 'clear') {
        drawings = []; saveDrawings();
        selected = null;
        selectMode('cursor');
      } else selectMode(id);
    };
    toolbar.append(b);
  });

  selectMode('cursor');

  function step() {
    const n = data.length;
    return n > 1 ? Math.max(1,data[n-1].time-data[n-2].time) : 900;
  }

  function logical(time) {
    if (!data.length) return null;
    let lo = 0;
    let hi = data.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (data[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    const i = lo;
    if (i === 0) return (time-data[0].time)/step();
    if (i === data.length) return i-1+(time-data[i-1].time)/step();
    return i-1+(time-data[i-1].time)/(data[i].time-data[i-1].time);
  }

  function timeAtLogical(l, interval = step()) {
    if (!data.length || !Number.isFinite(l)) return null;
    const i = Math.floor(l);
    if (i < 0) return data[0].time+l*interval;
    if (i >= data.length-1)
      return data[data.length-1].time+(l-data.length+1)*interval;
    return data[i].time+(l-i)*(data[i+1].time-data[i].time);
  }

  function point(x,y) {
    const time = timeAtLogical(scale.coordinateToLogical(x));
    const price = series.coordinateToPrice(y);
    return Number.isFinite(time) && Number.isFinite(price)
      ? {time,price} : null;
  }

  function xy(p) {
    const l = logical(p.time);
    return {
      x:l === null ? null : scale.logicalToCoordinate(l),
      y:series.priceToCoordinate(p.price)
    };
  }

  chart.subscribeCrosshairMove(p => {
    if (!first) return;
    hover = p.point ? point(p.point.x,p.point.y) : null;
    dirty = true;
  });

  let tap = null;
  host.addEventListener('pointerdown', event => {
    if (!event.isPrimary) {
      tap = null;
      return;
    }
    if (event.button !== 0 || drag || event.target.closest('.drawing-hit')) return;
    tap = {id:event.pointerId,x:event.clientX,y:event.clientY};
  });
  const moved = event => Math.hypot(event.clientX-tap.x,event.clientY-tap.y) > 6;
  host.addEventListener('pointermove', event => {
    if (tap?.id === event.pointerId && moved(event)) tap = null;
  });
  host.addEventListener('pointercancel', () => { tap = null; });
  host.addEventListener('pointerup', event => {
    if (!tap || tap.id !== event.pointerId) return;
    const wasDrag = drag || moved(event);
    tap = null;
    if (wasDrag) return;
    const rect = host.getBoundingClientRect();
    const x = event.clientX-rect.left;
    const y = event.clientY-rect.top;
    if (x < 0 || y < 0 || x >= scale.width() || y >= host.clientHeight-scale.height()) return;
    if (mode === 'cursor') {
      selected = null;
      dirty = true;
      return;
    }
    const a = point(x,y);
    if (!a) return;

    let d;
    if (mode === 'long' || mode === 'short') {
      const stop = series.coordinateToPrice(y+45);
      const risk = Number.isFinite(stop) ? Math.abs(a.price-stop) : 0;
      if (!Number.isFinite(risk) || risk <= 0) return;
      const sign = mode === 'long' ? 1 : -1;
      d = {
        type:mode,a,
        b:{time:a.time+step()*12,price:a.price-sign*risk},
        target:a.price+sign*risk*1.2
      };
    } else if (mode === 'horizontal' || mode === 'vertical') {
      d = {type:mode,a};
    } else {
      if (!first) {
        first = a;
        return;
      }
      d = {type:mode,a:first,b:a};
    }

    drawings.push(d); saveDrawings();
    selected = d;
    selectMode('cursor');
  });

  function shape(tag,attrs,d,part) {
    let el = layer.children[shapeIndex++];
    if (el?.localName !== tag) {
      const next = document.createElementNS(ns,tag);
      if (el) el.replaceWith(next);
      else layer.append(next);
      el = next;
    }
    Object.entries(attrs).forEach(([key,value]) => {
      if (el.getAttribute(key) !== String(value)) el.setAttribute(key,value);
    });
    const interactive = Boolean(d && part);
    el.classList.toggle('drawing-hit', interactive);
    el.style.cursor = interactive ? (part === 'move' ? 'move' : 'grab') : '';
    el.onpointerdown = interactive ? event => startDrag(event,d,part) : null;
    return el;
  }

  function line(x1,y1,x2,y2,color,d,part='move') {
    shape('line',{x1,y1,x2,y2,stroke:color,'stroke-width':1.4});
    if (d) shape('line',{
      x1,y1,x2,y2,stroke:'transparent','stroke-width':14
    },d,part);
  }

  function handle(x,y,d,part) {
    shape('circle',{
      cx:x,cy:y,r:5,fill:'#111113',
      stroke:'#e5c46b','stroke-width':1.5
    },d,part);
  }

  function label(x,y,text,color) {
    const node = shape('text',{x,y,fill:color,'font-size':11});
    if (node.textContent !== text) node.textContent = text;
  }

  function startDrag(e,d,part) {
    if (mode !== 'cursor' || drag) return;
    const rect = host.getBoundingClientRect();
    const start = point(e.clientX-rect.left,e.clientY-rect.top);
    if (!start) return;
    e.preventDefault();
    e.stopPropagation();
    selected = d;
    dirty = true;
    drag = {
      d,part,start,id:e.pointerId,
      original:JSON.parse(JSON.stringify(d))
    };
    layer.setPointerCapture(e.pointerId);
  }

  layer.addEventListener('pointermove',e => {
    if (!drag || e.pointerId !== drag.id) return;
    const rect = host.getBoundingClientRect();
    const p = point(e.clientX-rect.left,e.clientY-rect.top);
    if (!p) return;
    dirty = true;
    const {d,part,start,original:o} = drag;
    const dt = p.time-start.time;
    const dp = p.price-start.price;
    const position = d.type === 'long' || d.type === 'short';

    if (part === 'move') {
      d.a = {time:o.a.time+dt,price:o.a.price+dp};
      if (o.b) d.b = {time:o.b.time+dt,price:o.b.price+dp};
      if (position) d.target = o.target+dp;
    } else if (position) {
      const sign = d.type === 'long' ? 1 : -1;
      if (part === 'stop' && sign*(d.a.price-p.price)>0)
        d.b.price = p.price;
      if (part === 'target' && sign*(p.price-d.a.price)>0)
        d.target = p.price;
      if (part === 'width')
        d.b.time = Math.max(d.a.time+step(),p.time);
    } else if (part === 'a' || part === 'b') {
      d[part] = p;
    }
  });

  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null; saveDrawings();
    if (layer.hasPointerCapture(e.pointerId))
      layer.releasePointerCapture(e.pointerId);
  }

  layer.addEventListener('pointerup',endDrag);
  layer.addEventListener('pointercancel',endDrag);
  layer.addEventListener('lostpointercapture',endDrag);

  function render(w,h) {
    if (layer.getAttribute('width') !== String(w)) layer.setAttribute('width',w);
    if (layer.getAttribute('height') !== String(h)) layer.setAttribute('height',h);
    shapeIndex = 0;

    const preview = first && hover ? {type:mode,a:first,b:hover} : null;
    const active = preview ? [...drawings,preview] : drawings;

    active.forEach(d => {
      const editable = d === preview ? null : d;
      const a = xy(d.a);
      if (d.type === 'horizontal') {
        if (a.y !== null) {
          line(0,a.y,w,a.y,'#e5c46b',editable);
          label(Math.max(0,w-65),a.y-4,d.a.price.toFixed(2),'#e5c46b');
        }
        return;
      }
      if (d.type === 'vertical') {
        if (a.x !== null)
          line(a.x,0,a.x,h,'#60a5fa',editable);
        return;
      }

      if (!d.b) return;
      const b = xy(d.b);
      if ([a.x,a.y,b.x,b.y].some(v => !Number.isFinite(v))) return;

      const left = Math.min(a.x,b.x);
      const right = Math.max(a.x,b.x);

      if (d.type === 'trend') {
        line(a.x,a.y,b.x,b.y,'#e5c46b',editable);
      } else if (d.type === 'rectangle') {
        shape('rect',{
          x:left,y:Math.min(a.y,b.y),
          width:right-left,height:Math.abs(b.y-a.y),
          fill:'#60a5fa','fill-opacity':0.13,
          stroke:'#60a5fa'
        },editable,'move');
      } else if (d.type === 'long' || d.type === 'short') {
        const t = series.priceToCoordinate(d.target);
        if (!Number.isFinite(t)) return;

        [[b.y,'var(--red)'],[t,'#39dc95']].forEach(([y,color]) => {
          shape('rect',{
            x:left,y:Math.min(a.y,y),
            width:right-left,height:Math.abs(y-a.y),
            fill:color,'fill-opacity':0.18,stroke:color
          },editable,'move');
        });

        line(left,a.y,right,a.y,'#e5c46b',editable);
        const rr = Math.abs(d.target-d.a.price)/
                   Math.abs(d.b.price-d.a.price);

        label(left+5,a.y-5,'Entry '+d.a.price.toFixed(2),'#e5c46b');
        label(left+5,b.y-5,'SL '+d.b.price.toFixed(2),'var(--red)');
        label(left+5,t-5,'TP1 '+d.target.toFixed(2),'#39dc95');
        label(left+5,(a.y+t)/2,'R:R 1:'+rr.toFixed(2),'#39dc95');

        if (selected === d && mode === 'cursor') {
          handle(right,b.y,d,'stop');
          handle(right,t,d,'target');
          handle(right,a.y,d,'width');
        }
        return;
      }

      if (selected === d && mode === 'cursor') {
        handle(a.x,a.y,d,'a');
        handle(b.x,b.y,d,'b');
      }
    });
    while (layer.children.length > shapeIndex) layer.lastElementChild.remove();
  }

  function renderCrosshair(w,h,origin,next) {
    if (!cursor) {
      crosshair.hidden = true;
      return;
    }
    const rect = host.getBoundingClientRect();
    const x = cursor.x-rect.left;
    const y = cursor.y-rect.top;
    if (x < 0 || x >= w || y < 0 || y >= h || origin === next) {
      crosshair.hidden = true;
      return;
    }

    const activeFrame = document.querySelector('[data-tf][aria-pressed=true]')?.dataset.tf;
    const interval = { M5:300,M15:900,H1:3600,H4:14400 }[activeFrame];
    const time = timeAtLogical((x-origin)/(next-origin),interval);
    const price = series.coordinateToPrice(y);
    if (!Number.isFinite(time) || !Number.isFinite(price)) {
      crosshair.hidden = true;
      return;
    }
    crossPrice.textContent = price.toFixed(2);
    crossTime.textContent = dateFormat.format(time*1000) + ' UTC';
    crosshair.hidden = false;
    crossVertical.style.cssText = 'left:'+x+'px;height:'+h+'px';
    crossHorizontal.style.cssText = 'top:'+y+'px;width:'+w+'px';
    crossPrice.style.cssText = 'top:'+y+'px;left:'+w+'px';
    const half = Math.min(crossTime.offsetWidth/2,w/2);
    crossTime.style.cssText = 'top:'+h+'px;left:'+Math.max(half,Math.min(w-half,x))+'px';
  }

  function update() {
    if (!document.hidden && (dirty || drawings.length || first || cursor || cursorDirty)) {
      const w = scale.width();
      const h = Math.max(0,host.clientHeight-scale.height());
      const anchor = data.at(-1);
      const viewport = anchor ? [
        w,h,scale.logicalToCoordinate(0),scale.logicalToCoordinate(1),
        series.priceToCoordinate(anchor.close),series.priceToCoordinate(anchor.close + 1)
      ] : [w,h];
      // Price-axis drags can change the projection without a time-scale event.
      const changed = viewport.length !== previousViewport?.length ||
        viewport.some((value,index) => value !== previousViewport?.[index]);
      if (dirty || changed) render(w,h);
      if (cursorDirty || (cursor && (dirty || changed))) renderCrosshair(w,h,viewport[2],viewport[3]);
      previousViewport = viewport;
      cursorDirty = dirty = false;
    }
    requestAnimationFrame(update);
  }
  requestAnimationFrame(update);

  document.addEventListener('keydown',e => {
    if (e.key === 'Escape') {
      selected = null;
      selectMode('cursor');
    }
    if (e.key === 'Delete' && selected &&
        !['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)) {
      drawings = drawings.filter(d => d !== selected); saveDrawings();
      selected = null;
      dirty = true;
    }
  });
};
