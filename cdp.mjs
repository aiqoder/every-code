import WebSocket from 'ws'
const port = process.env.CDP_PORT || '57208'
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.find((item) => item.url.startsWith('http://localhost:5173'))
const url = page.webSocketDebuggerUrl
const ws=new WebSocket(url)
let id=1
const send=(method,params={})=>new Promise((res)=>{const my=id++;const h=(data)=>{const m=JSON.parse(data);if(m.id===my){ws.off('message',h);res(m)}};ws.on('message',h);ws.send(JSON.stringify({id:my,method,params}))})
ws.on('open',async()=>{
  const r=await send('Runtime.evaluate',{expression:process.argv[2],returnByValue:true,awaitPromise:true})
  console.log(JSON.stringify(r.result,null,1).slice(0,2000))
  ws.close()
})
