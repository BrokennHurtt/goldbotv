const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, 'public');
const now = Date.now();
const stats = {
  win: 8, loss: 4, expired: 2,
  pending: 1, open: 0,
  scored: 12, netR: 4.8
};

function candles(tf) {
  const step = ({M5:300,M15:900,H1:3600,H4:14400})[tf] || 900;
  let price = 3560;
  return Array.from({length:200}, (_, i) => {
    const open = price;
    const close = open + Math.sin(i * 1.7) * 3 + Math.cos(i * .13) * 1.5 - .12;
    price = close;
    const time = Math.floor(now / 1000 / step) * step - (200-i)*step;
    return {
      time, t:time*1000,
      open, high:Math.max(open,close)+1.4,
      low:Math.min(open,close)-1.2, close,
      o:open, h:Math.max(open,close)+1.4,
      l:Math.min(open,close)-1.2, c:close
    };
  });
}

const types = {
  '.html':'text/html; charset=utf-8',
  '.css':'text/css; charset=utf-8',
  '.js':'application/javascript; charset=utf-8',
  '.svg':'image/svg+xml',
  '.png':'image/png'
};

http.createServer((req,res) => {
  const url = new URL(req.url,'http://127.0.0.1');
  const route = url.pathname;

  function json(data,status=200) {
    res.writeHead(status,{'Content-Type':'application/json'});
    res.end(JSON.stringify(data));
  }

  if(req.method !== 'GET') return json({error:'Preview only'},403);

  if(route === '/api/dashboard/chart') {
    return json({
      candles:candles(url.searchParams.get('tf')),
      preview:true, stale:true, at:now
    });
  }

  if(route === '/api/dashboard/signals') {
    return json({
  signals: [
    {
      id: 1001, side: 'BUY', status: 'pending',
      entryLow: 3530.20, entryHigh: 3532.50,
      sl: 3525.00, tp1: 3538.34,
      rr: 1.1, timeframe: 'M15',
      setup: 'FVG-06', at: now,
      expiresAt: now + 7200000
    },
    {
      id: 1002, side: 'SELL', status: 'win',
      entryLow: 3541.02, entryHigh: 3542.51,
      sl: 3549.01, tp1: 3533.79,
      rr: 1.1, timeframe: 'M15',
      setup: 'FVG-06', at: now - 10800000,
      closedAt: now - 3600000,
      expiresAt: now - 3600000,
      resultR: 1.1
    }
  ],
  stats, limited:false
});
  }

  if(route.startsWith('/api/') && /price|quote/.test(route)) {
    return json({price:3534.50,at:now,preview:true,stale:true});
  }

  if(route.startsWith('/api/')) {
    return json({error:'Disabled in preview'},403);
  }

  const name = ['/','/signals','/history','/statistics','/analysis'].includes(route)
    ? 'goldbot-dashboard.html' : route.slice(1);

  const file = path.resolve(root,name);

  if(!file.startsWith(root + path.sep) ||
     !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404);
    return res.end('Not found');
  }

  res.writeHead(200,{
    'Content-Type':types[path.extname(file)] || 'application/octet-stream'
  });
  fs.createReadStream(file).pipe(res);
}).listen(8085,'127.0.0.1',() => {
  console.log('GOLDBOT V3 - LOCAL SAMPLE DATA ONLY');
  console.log('http://127.0.0.1:8085');
});
