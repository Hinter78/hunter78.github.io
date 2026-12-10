const express = require("express");
const http = require("http");
const { WebSocketServer } = require("ws");

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Friends Call</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #14161f; color: #fff; height: 100vh; overflow: hidden; }

    #join { position: relative; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; overflow: hidden; background: linear-gradient(to bottom, #060b24 0%, #14224f 55%, #2c3e73 100%); }
    #join > .box { position: relative; z-index: 3; display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 28px 36px; background: rgba(10, 16, 40, 0.72); border-radius: 18px; border: 3px solid transparent; animation: boxGlow 4s linear infinite; backdrop-filter: blur(4px); }
    #join h1 { margin: 0; text-shadow: 0 0 14px rgba(255,255,255,.5); }
    #join input, #join select, #join button { font-size: 18px; padding: 12px 18px; border-radius: 10px; border: none; width: 260px; }
    #join button { background: #c8283c; color: #fff; cursor: pointer; }
    #join button:hover { background: #e03348; }
    #error { color: #ff9b9b; min-height: 20px; }

    @keyframes boxGlow {
      0% { box-shadow: 0 0 18px #ff3b3b; border-color: #ff3b3b; }
      25% { box-shadow: 0 0 18px #ffd23b; border-color: #ffd23b; }
      50% { box-shadow: 0 0 18px #3bff6a; border-color: #3bff6a; }
      75% { box-shadow: 0 0 18px #3b9bff; border-color: #3b9bff; }
      100% { box-shadow: 0 0 18px #ff3b3b; border-color: #ff3b3b; }
    }

    .lights { position: absolute; left: 0; right: 0; top: 0; height: 46px; z-index: 4; display: flex; justify-content: space-around; align-items: flex-start; pointer-events: none; }
    .lights::before { content: ""; position: absolute; left: 0; right: 0; top: 6px; height: 3px; background: #0b3d1e; }
    .bulb { position: relative; width: 14px; height: 22px; margin-top: 8px; border-radius: 50% 50% 50% 50% / 40% 40% 60% 60%; animation: twinkle 1.6s ease-in-out infinite; }
    .bulb:nth-child(4n+1) { background: #ff3b3b; color: #ff3b3b; }
    .bulb:nth-child(4n+2) { background: #ffd23b; color: #ffd23b; animation-delay: .4s; }
    .bulb:nth-child(4n+3) { background: #3bff6a; color: #3bff6a; animation-delay: .8s; }
    .bulb:nth-child(4n+4) { background: #3b9bff; color: #3b9bff; animation-delay: 1.2s; }
    @keyframes twinkle {
      0%, 100% { opacity: 1; box-shadow: 0 0 14px 4px currentColor; }
      50% { opacity: .35; box-shadow: 0 0 4px 1px currentColor; }
    }

    .snow { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
    .flake { position: absolute; top: -10px; background: #fff; border-radius: 50%; opacity: .85; animation: fall linear infinite; }
    @keyframes fall {
      to { transform: translateY(105vh) translateX(40px); }
    }

    .village { position: absolute; left: 0; right: 0; bottom: 0; height: 190px; z-index: 2; pointer-events: none; }
    .ground { position: absolute; left: 0; right: 0; bottom: 0; height: 46px; background: linear-gradient(to bottom, #f4f8ff, #cfdcf2); border-radius: 50% 50% 0 0 / 22px 22px 0 0; }
    .house { position: absolute; bottom: 30px; background: #3a2a3f; }
    .house::before { content: ""; position: absolute; left: -10px; right: -10px; top: -26px; height: 28px; background: #f4f8ff; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
    .house .win { position: absolute; width: 16px; height: 16px; background: #ffcf5a; box-shadow: 0 0 14px 4px rgba(255, 207, 90, .75); animation: glow 3s ease-in-out infinite; }
    @keyframes glow { 0%, 100% { opacity: 1; } 50% { opacity: .65; } }
    .tree { position: absolute; bottom: 36px; width: 0; height: 0; border-left: 18px solid transparent; border-right: 18px solid transparent; border-bottom: 62px solid #0f4d2b; }
    .tree::after { content: ""; position: absolute; left: -6px; top: 62px; width: 12px; height: 12px; background: #4a2e1a; }

    #call { display: none; height: 100%; }
    #main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    #videos { flex: 1; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 8px; padding: 8px; overflow: auto; }
    .tile { position: relative; background: #000; border-radius: 10px; overflow: hidden; min-height: 200px; }
    .tile video { width: 100%; height: 100%; object-fit: cover; }
    .tile span { position: absolute; left: 8px; bottom: 8px; background: rgba(0,0,0,.6); padding: 2px 8px; border-radius: 6px; font-size: 14px; }
    #controls { display: flex; gap: 10px; justify-content: center; padding: 10px; flex-wrap: wrap; }
    #controls button { font-size: 16px; padding: 10px 18px; border: none; border-radius: 10px; background: #2a2e44; color: #fff; cursor: pointer; }
    #controls .leave { background: #d9435a; }
    #chat { display: none; width: 320px; flex-direction: column; background: #1c1f2e; border-left: 1px solid #2a2e44; }
    #chatTitle { padding: 12px; font-weight: bold; border-bottom: 1px solid #2a2e44; }
    #messages { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
    .msg { background: #2a2e44; padding: 6px 10px; border-radius: 8px; word-wrap: break-word; }
    .msg b { color: #9aa5ff; }
    #chatForm { display: flex; gap: 6px; padding: 10px; border-top: 1px solid #2a2e44; }
    #chatInput { flex: 1; padding: 10px; border-radius: 8px; border: none; font-size: 15px; }
    #chatForm button { padding: 10px 14px; border: none; border-radius: 8px; background: #5b6cff; color: #fff; cursor: pointer; }
    @media (max-width: 700px) { #chat { position: fixed; right: 0; top: 0; bottom: 0; width: 85%; z-index: 5; } .village { height: 150px; } }
  </style>
</head>
<body>

  <div id="join">
    <div class="lights" id="lights"></div>
    <div class="snow" id="snow"></div>
    <div class="village">
      <div class="house" style="left: 6%; width: 70px; height: 54px;"><div class="win" style="left: 10px; top: 14px;"></div><div class="win" style="right: 10px; top: 14px; animation-delay: .7s;"></div></div>
      <div class="tree" style="left: 17%;"></div>
      <div class="house" style="left: 26%; width: 90px; height: 74px;"><div class="win" style="left: 14px; top: 18px; animation-delay: .3s;"></div><div class="win" style="right: 14px; top: 18px; animation-delay: 1.1s;"></div></div>
      <div class="tree" style="left: 40%;"></div>
      <div class="house" style="left: 48%; width: 64px; height: 50px;"><div class="win" style="left: 24px; top: 14px; animation-delay: .9s;"></div></div>
      <div class="tree" style="left: 59%;"></div>
      <div class="house" style="left: 66%; width: 100px; height: 80px;"><div class="win" style="left: 16px; top: 20px; animation-delay: .5s;"></div><div class="win" style="right: 16px; top: 20px; animation-delay: 1.4s;"></div></div>
      <div class="tree" style="left: 82%;"></div>
      <div class="house" style="left: 88%; width: 66px; height: 52px;"><div class="win" style="left: 24px; top: 14px; animation-delay: .2s;"></div></div>
      <div class="ground"></div>
    </div>

    <div class="box">
      <h1>Friends Call</h1>
      <input id="name" placeholder="Your name" autofocus>
      <select id="room">
        <option value="room1">Room 1</option>
        <option value="room2">Room 2</option>
        <option value="room3">Room 3 (code needed)</option>
      </select>
      <input id="code" placeholder="Room 3 code" style="display:none">
      <div id="error"></div>
      <button id="go">Join call</button>
    </div>
  </div>

  <div id="call">
    <div id="main">
      <div id="videos"></div>
      <div id="controls">
        <button id="mute">Mute</button>
        <button id="cam">Camera off</button>
        <button id="share">Share screen</button>
        <button id="chatBtn">Chat</button>
        <button class="leave" id="leave">Leave</button>
      </div>
    </div>
    <div id="chat">
      <div id="chatTitle">Chat</div>
      <div id="messages"></div>
      <form id="chatForm">
        <input id="chatInput" placeholder="Type a message" autocomplete="off" maxlength="500">
        <button type="submit">Send</button>
      </form>
    </div>
  </div>

  <script>
    const roomSelect = document.getElementById("room");
    const codeInput = document.getElementById("code");
    const errorBox = document.getElementById("error");
    const videos = document.getElementById("videos");
    const chatPanel = document.getElementById("chat");
    const messagesBox = document.getElementById("messages");
    const shareBtn = document.getElementById("share");

    (function decorate() {
      const lights = document.getElementById("lights");
      for (let i = 0; i < 28; i++) {
        const b = document.createElement("div");
        b.className = "bulb";
        lights.appendChild(b);
      }
      const snow = document.getElementById("snow");
      for (let i = 0; i < 70; i++) {
        const f = document.createElement("div");
        f.className = "flake";
        const size = 2 + Math.random() * 5;
        f.style.width = size + "px";
        f.style.height = size + "px";
        f.style.left = Math.random() * 100 + "%";
        f.style.animationDuration = 6 + Math.random() * 9 + "s";
        f.style.animationDelay = -Math.random() * 12 + "s";
        snow.appendChild(f);
      }
    })();

    roomSelect.onchange = () => {
      codeInput.style.display = roomSelect.value === "room3" ? "block" : "none";
      errorBox.textContent = "";
    };

    const peers = {};
    let ws, localStream, myId, screenStream = null;
    const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

    function addTile(id, name, stream, muted) {
      let tile = document.getElementById("tile-" + id);
      if (!tile) {
        tile = document.createElement("div");
        tile.className = "tile";
        tile.id = "tile-" + id;
        tile.innerHTML = "<video autoplay playsinline></video><span></span>";
        videos.appendChild(tile);
      }
      const v = tile.querySelector("video");
      v.srcObject = stream;
      v.muted = !!muted;
      tile.querySelector("span").textContent = name;
    }

    function removeTile(id) {
      const t = document.getElementById("tile-" + id);
      if (t) t.remove();
      if (peers[id]) { peers[id].close(); delete peers[id]; }
    }

    function makePeer(id, name) {
      const pc = new RTCPeerConnection(rtcConfig);
      peers[id] = pc;
      localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
      pc.onicecandidate = (e) => {
        if (e.candidate) ws.send(JSON.stringify({ type: "ice", to: id, candidate: e.candidate }));
      };
      pc.ontrack = (e) => addTile(id, name, e.streams[0], false);
      return pc;
    }

    function addMessage(m) {
      const div = document.createElement("div");
      div.className = "msg";
      const who = document.createElement("b");
      who.textContent = m.name + ": ";
      const text = document.createElement("span");
      text.textContent = m.text;
      div.appendChild(who);
      div.appendChild(text);
      messagesBox.appendChild(div);
      messagesBox.scrollTop = messagesBox.scrollHeight;
    }

    function setOutgoingVideo(track) {
      Object.values(peers).forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
        if (sender) sender.replaceTrack(track);
      });
    }

    async function startShare() {
      try {
        screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      } catch (e) {
        return;
      }
      const screenTrack = screenStream.getVideoTracks()[0];
      setOutgoingVideo(screenTrack);
      const mine = new MediaStream([screenTrack]);
      addTile("me", "You (sharing screen)", mine, true);
      shareBtn.textContent = "Stop sharing";
      screenTrack.onended = stopShare;
    }

    function stopShare() {
      if (!screenStream) return;
      screenStream.getTracks().forEach((t) => t.stop());
      screenStream = null;
      const camTrack = localStream.getVideoTracks()[0];
      setOutgoingVideo(camTrack);
      addTile("me", document.getElementById("name").value.trim() + " (you)", localStream, true);
      shareBtn.textContent = "Share screen";
    }

    function leaveCall() {
      Object.keys(peers).forEach((id) => { peers[id].close(); delete peers[id]; });
      if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
      if (localStream) localStream.getTracks().forEach((t) => t.stop());
      if (ws) { ws.onclose = null; ws.close(); }
      location.reload();
    }

    async function joinCall() {
      const name = document.getElementById("name").value.trim();
      if (!name) return;
      errorBox.textContent = "";

      try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      } catch (e) {
        errorBox.textContent = "Allow camera and microphone to join.";
        return;
      }

      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(proto + "://" + location.host);

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "join", room: roomSelect.value, name, code: codeInput.value.trim() }));
      };

      ws.onclose = () => {
        if (document.getElementById("call").style.display === "flex") location.reload();
      };

      ws.onmessage = async (event) => {
        const msg = JSON.parse(event.data);

        if (msg.type === "error") {
          errorBox.textContent = msg.message;
          localStream.getTracks().forEach((t) => t.stop());
          ws.onclose = null;
          ws.close();
          return;
        }

        if (msg.type === "joined") {
          myId = msg.id;
          document.getElementById("join").style.display = "none";
          document.getElementById("call").style.display = "flex";
          document.getElementById("chatTitle").textContent = "Chat - " + roomSelect.options[roomSelect.selectedIndex].text;
          if (!navigator.mediaDevices.getDisplayMedia) shareBtn.style.display = "none";
          addTile("me", name + " (you)", localStream, true);
          (msg.history || []).forEach(addMessage);
          for (const p of msg.peers) {
            const pc = makePeer(p.id, p.name);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(JSON.stringify({ type: "offer", to: p.id, offer }));
          }
        }

        if (msg.type === "chat") addMessage(msg);

        if (msg.type === "offer") {
          const pc = makePeer(msg.from, msg.name);
          await pc.setRemoteDescription(msg.offer);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          ws.send(JSON.stringify({ type: "answer", to: msg.from, answer }));
          if (screenStream) setOutgoingVideo(screenStream.getVideoTracks()[0]);
        }

        if (msg.type === "answer" && peers[msg.from]) {
          await peers[msg.from].setRemoteDescription(msg.answer);
          if (screenStream) setOutgoingVideo(screenStream.getVideoTracks()[0]);
        }

        if (msg.type === "ice" && peers[msg.from]) {
          try { await peers[msg.from].addIceCandidate(msg.candidate); } catch {}
        }

        if (msg.type === "left") removeTile(msg.id);
      };
    }

    document.getElementById("go").onclick = joinCall;
    document.getElementById("name").addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });
    codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });

    document.getElementById("mute").onclick = (e) => {
      const t = localStream.getAudioTracks()[0];
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Mute" : "Unmute";
    };
    document.getElementById("cam").onclick = (e) => {
      const t = localStream.getVideoTracks()[0];
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Camera off" : "Camera on";
    };
    shareBtn.onclick = () => { if (screenStream) stopShare(); else startShare(); };
    document.getElementById("chatBtn").onclick = () => {
      chatPanel.style.display = chatPanel.style.display === "flex" ? "none" : "flex";
      if (chatPanel.style.display === "flex") {
        messagesBox.scrollTop = messagesBox.scrollHeight;
        document.getElementById("chatInput").focus();
      }
    };
    document.getElementById("chatForm").onsubmit = (e) => {
      e.preventDefault();
      const input = document.getElementById("chatInput");
      const text = input.value.trim();
      if (!text) return;
      ws.send(JSON.stringify({ type: "chat", text }));
      input.value = "";
    };
    document.getElementById("leave").onclick = leaveCall;
    window.addEventListener("beforeunload", () => { if (ws) ws.close(); });
  </script>
</body>
</html>`;

const app = express();
app.get("/", (req, res) => res.type("html").send(PAGE));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const ROOM3_CODE = "1201";
const VALID_ROOMS = ["room1", "room2", "room3"];
const MAX_HISTORY = 100;
const rooms = {};
const history = { room1: [], room2: [], room3: [] };
let nextId = 1;

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function removeFromRoom(ws) {
  if (ws.room && rooms[ws.room] && rooms[ws.room].has(ws.id)) {
    rooms[ws.room].delete(ws.id);
    for (const p of rooms[ws.room].values()) {
      send(p, { type: "left", id: ws.id });
    }
  }
}

wss.on("connection", (ws) => {
  ws.id = String(nextId++);
  ws.room = null;
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === "join") {
      if (ws.room) return;
      if (!VALID_ROOMS.includes(msg.room)) return;
      if (msg.room === "room3" && msg.code !== ROOM3_CODE) {
        send(ws, { type: "error", message: "Wrong code for Room 3." });
        return;
      }
      ws.room = msg.room;
      ws.name = String(msg.name || "Guest").slice(0, 30);
      rooms[ws.room] = rooms[ws.room] || new Map();
      const room = rooms[ws.room];

      const others = [...room.values()].map((p) => ({ id: p.id, name: p.name }));
      send(ws, { type: "joined", id: ws.id, peers: others, history: history[ws.room] });

      room.set(ws.id, ws);
    }

    if (msg.type === "chat" && ws.room) {
      const text = String(msg.text || "").trim().slice(0, 500);
      if (!text) return;
      const entry = { type: "chat", name: ws.name, text };
      history[ws.room].push(entry);
      if (history[ws.room].length > MAX_HISTORY) history[ws.room].shift();
      for (const p of rooms[ws.room].values()) send(p, entry);
    }

    if (["offer", "answer", "ice"].includes(msg.type) && ws.room) {
      const target = rooms[ws.room] && rooms[ws.room].get(msg.to);
      if (target) send(target, { ...msg, from: ws.id, name: ws.name });
    }
  });

  ws.on("close", () => removeFromRoom(ws));
  ws.on("error", () => removeFromRoom(ws));
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) { removeFromRoom(ws); return ws.terminate(); }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log("Running on port " + PORT));
