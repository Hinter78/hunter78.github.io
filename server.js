const express = require("express");
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PAGE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <​title>Friends Call<​/title>
  <style>
    :root { --bg: #14161f; --text: #fff; --panel: #1c1f2e; --panel2: #2a2e44; --border: #2a2e44; --input-bg: #fff; --input-text: #111; }
    body.light { --bg: #eef1f8; --text: #14161f; --panel: #ffffff; --panel2: #e1e6f2; --border: #cfd6e8; --input-bg: #fff; --input-text: #111; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--text); height: 100vh; overflow: hidden; }
    #themeBtn { position: fixed; top: 52px; left: 12px; z-index: 20; padding: 8px 14px; border: none; border-radius: 20px; background: var(--panel2); color: var(--text); cursor: pointer; font-size: 14px; }
    #timer { position: fixed; top: 14px; left: 12px; z-index: 20; padding: 6px 14px; border-radius: 20px; background: var(--panel2); color: var(--text); font-size: 14px; font-variant-numeric: tabular-nums; display: none; }
    #join { position: relative; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; overflow: hidden; background: linear-gradient(to bottom, #060b24 0%, #14224f 55%, #2c3e73 100%); color: #fff; }
    body.light #join { background: linear-gradient(to bottom, #8fb4e8 0%, #c5daf5 55%, #e8f0fb 100%); color: #14161f; }
    #join > .box { position: relative; z-index: 3; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 26px 34px; background: rgba(10, 16, 40, 0.72); border-radius: 18px; border: 3px solid transparent; animation: boxGlow 4s linear infinite; backdrop-filter: blur(4px); color: #fff; }
    body.light #join > .box { background: rgba(255, 255, 255, 0.78); color: #14161f; }
    #join h1 { margin: 0; text-shadow: 0 0 14px rgba(255,255,255,.5); }
    body.light #join h1 { text-shadow: none; }
    #join input[type=text], #join input:not([type]), #join select, #join .btn { font-size: 18px; padding: 12px 18px; border-radius: 10px; border: none; width: 270px; }
    #join .btn { background: #c8283c; color: #fff; cursor: pointer; }
    #join .btn:hover { background: #e03348; }
    #join .btn.alt { background: #3b5bdb; }
    #join label.remember { font-size: 15px; display: flex; gap: 8px; align-items: center; }
    #error { color: #ff9b9b; min-height: 20px; }
    body.light #error { color: #c0222f; }
    #roomList { font-size: 14px; opacity: .9; text-align: center; line-height: 1.5; }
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
    @keyframes twinkle { 0%, 100% { opacity: 1; box-shadow: 0 0 14px 4px currentColor; } 50% { opacity: .35; box-shadow: 0 0 4px 1px currentColor; } }
    .snow { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
    .flake { position: absolute; top: -10px; background: #fff; border-radius: 50%; opacity: .85; animation: fall linear infinite; }
    @keyframes fall { to { transform: translateY(105vh) translateX(40px); } }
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
    .tile video { width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); }
    .tile .avatar { display: none; position: absolute; inset: 0; align-items: center; justify-content: center; background: #1c1f2e; }
    .tile.camoff .avatar { display: flex; }
    .avatar div { width: 96px; height: 96px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 48px; font-weight: bold; color: #fff; }
    .tile span.label { position: absolute; left: 8px; bottom: 8px; background: rgba(0,0,0,.6); color: #fff; padding: 2px 8px; border-radius: 6px; font-size: 14px; z-index: 2; }
    .tile .micIcon { position: absolute; right: 8px; bottom: 8px; z-index: 2; font-size: 16px; background: rgba(0,0,0,.6); border-radius: 6px; padding: 2px 6px; display: none; }
    .tile.muted .micIcon { display: block; }
    .tile.speaking { outline: 3px solid #3bff6a; box-shadow: 0 0 16px #3bff6a; }
    .thumbWrap { position: relative; width: 64px; height: 48px; }
    .thumb { width: 100%; height: 100%; object-fit: cover; border-radius: 6px; cursor: pointer; }
    #bgPanel .thumbX { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; padding: 0; border-radius: 50%; background: #d9435a; color: #fff; font-size: 11px; line-height: 1; }
    .leavingBadge { display: none; position: absolute; top: 8px; left: 50%; transform: translateX(-50%); background: rgba(217, 67, 90, .92); color: #fff; padding: 4px 14px; border-radius: 14px; font-size: 14px; font-weight: bold; z-index: 3; }
    .tile.leaving .leavingBadge { display: block; }
    .tile.leaving video { opacity: .55; }
    .float { position: absolute; bottom: 40px; font-size: 44px; pointer-events: none; animation: floatUp 2.4s ease-out forwards; z-index: 10; }
    @keyframes floatUp { 0% { transform: translateY(0) scale(.6); opacity: 1; } 100% { transform: translateY(-190px) scale(1.4); opacity: 0; } }
    #controls { display: flex; gap: 10px; justify-content: center; padding: 10px; flex-wrap: wrap; position: relative; }
    #controls button { font-size: 16px; padding: 10px 18px; border: none; border-radius: 10px; background: var(--panel2); color: var(--text); cursor: pointer; }
    #controls .leave { background: #d9435a; color: #fff; }
    #emojiPicker { display: none; position: absolute; bottom: 62px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 8px; gap: 6px; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; }
    #emojiPicker button { font-size: 26px; padding: 6px 10px; background: transparent; }
    #chat { display: none; width: 320px; min-width: 0; flex-shrink: 0; overflow: hidden; flex-direction: column; background: var(--panel); border-left: 1px solid var(--border); }
    #chatTitle { position: relative; }
    .xBtn { position: absolute; top: 6px; left: 6px; width: 28px; height: 28px; border: none; border-radius: 50%; background: #d9435a; color: #fff; font-size: 16px; line-height: 1; cursor: pointer; z-index: 5; }
    #chatTitle .xBtn { top: 50%; transform: translateY(-50%); }
    #chatTitle .titleText { margin-left: 36px; }
    #hostPanel .xBtn { position: sticky; align-self: flex-start; flex-shrink: 0; }
    #chatTitle { padding: 12px; font-weight: bold; border-bottom: 1px solid var(--border); }
    #messages { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
    .msg { background: var(--panel2); padding: 6px 10px; border-radius: 8px; word-wrap: break-word; position: relative; }
    .msgReacts { margin-top: 4px; font-size: 14px; }
    .reactBtn { position: absolute; right: 6px; top: 4px; border: none; background: transparent; cursor: pointer; font-size: 14px; opacity: .5; }
    .reactBtn:hover { opacity: 1; }
    .miniPicker { display: none; flex-wrap: wrap; gap: 2px; margin-top: 6px; padding: 4px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
    .miniPicker button { border: none; background: transparent; cursor: pointer; font-size: 20px; padding: 2px 5px; border-radius: 6px; }
    .miniPicker button:hover { background: var(--panel2); }
    #typing { min-height: 18px; padding: 0 12px; font-size: 13px; opacity: .8; }
    #chatForm { display: flex; gap: 6px; padding: 10px; border-top: 1px solid var(--border); }
    #chatInput { flex: 1; min-width: 0; padding: 10px; border-radius: 8px; border: none; font-size: 15px; background: var(--input-bg); color: var(--input-text); }
    #picBtn { display: flex; align-items: center; padding: 0 10px; border-radius: 8px; background: var(--panel2); cursor: pointer; font-size: 18px; }
    .msg img { display: block; max-width: 100%; max-height: 220px; margin-top: 6px; border-radius: 8px; }
    #chatForm button { flex-shrink: 0; padding: 10px 14px; border: none; border-radius: 8px; background: #5b6cff; color: #fff; cursor: pointer; }
    #toasts { position: fixed; top: 14px; right: 14px; z-index: 30; display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
    .toast { background: var(--panel); color: var(--text); border: 1px solid var(--border); border-left: 5px solid #5b6cff; padding: 10px 14px; border-radius: 10px; max-width: 280px; box-shadow: 0 6px 20px rgba(0,0,0,.35); animation: toastIn .25s ease-out, toastOut .4s ease-in 3.6s forwards; }
    .toast b { display: block; font-size: 13px; margin-bottom: 2px; }
    @keyframes toastIn { from { transform: translateX(40px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
    @keyframes toastOut { to { opacity: 0; transform: translateY(-10px); } }
    #bgPanel { display: none; position: absolute; bottom: 62px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px; gap: 8px; flex-direction: column; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; min-width: 220px; max-width: 300px; }
    #bgPanel button, #bgPanel label { font-size: 14px; padding: 8px 12px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); cursor: pointer; text-align: center; }
    .hostBar { position: absolute; top: 8px; right: 8px; display: none; gap: 4px; z-index: 6; }
    .hostBar button { font-size: 12px; padding: 4px 7px; border: none; border-radius: 6px; background: rgba(0,0,0,.65); color: #fff; cursor: pointer; }
    .hostBar button.on { background: #d9435a; }
    body.isHost .hostBar { display: flex; }
    body:not(.isFullHost) .hostBar button[data-action="ban"] { display: none; }
    #hostPanel { display: none; position: absolute; bottom: 62px; right: 10px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px; gap: 8px; flex-direction: column; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; min-width: 240px; max-height: 70vh; overflow-y: auto; }
    #hostPanel button { font-size: 14px; padding: 8px 12px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); cursor: pointer; }
    #hostPanel button.on { background: #d9435a; color: #fff; }
    #hostPanel .sectionTitle { font-size: 13px; font-weight: bold; margin-top: 4px; }
    body:not(.isFullHost) .hunterOnly { display: none; }
    #callSnow { position: absolute; inset: 0; z-index: 4; pointer-events: none; overflow: hidden; }
    #callLights { position: absolute; left: 0; right: 0; top: 0; height: 40px; z-index: 5; display: flex; justify-content: space-around; align-items: flex-start; pointer-events: none; }
    #callLights::before { content: ""; position: absolute; left: 0; right: 0; top: 6px; height: 3px; background: #0b3d1e; }
    #main { position: relative; }
    #countdown { display: block; position: absolute; top: 42px; left: 50%; transform: translateX(-50%); z-index: 6; background: repeating-linear-gradient(45deg, #c8283c 0, #c8283c 12px, #ffffff 12px, #ffffff 24px); color: #0f4d2b; padding: 6px 20px; border-radius: 16px; border: 3px solid #0f4d2b; font-size: 15px; font-weight: bold; text-shadow: 0 0 4px #fff, 0 0 6px #fff; pointer-events: none; white-space: nowrap; animation: countGlow 2.4s ease-in-out infinite; }
    @keyframes countGlow { 0%, 100% { box-shadow: 0 0 10px #ffd23b, 0 0 18px rgba(255, 210, 59, .5); } 50% { box-shadow: 0 0 20px #ffd23b, 0 0 34px rgba(255, 210, 59, .9); } }
    #santaBanner { display: none; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 20; background: rgba(10, 16, 40, .92); color: #fff; border: 3px solid #ffd23b; border-radius: 18px; padding: 24px 36px; font-size: 26px; font-weight: bold; text-align: center; box-shadow: 0 0 30px #ffd23b; pointer-events: none; }
    #announceBanner { display: none; position: absolute; top: 90px; left: 50%; transform: translateX(-50%); z-index: 22; max-width: 80%; background: linear-gradient(135deg, #c8283c, #0f4d2b); color: #fff; border: 3px solid #ffd23b; border-radius: 16px; padding: 16px 28px; font-size: 22px; font-weight: bold; text-align: center; box-shadow: 0 0 26px #ffd23b; pointer-events: none; }
    #pollBox { display: none; position: absolute; top: 90px; right: 12px; z-index: 21; width: 260px; background: var(--panel); color: var(--text); border: 2px solid #ffd23b; border-radius: 14px; padding: 12px; box-shadow: 0 6px 20px rgba(0,0,0,.45); }
    #pollBox .q { font-weight: bold; margin-bottom: 8px; }
    #pollBox .opt { position: relative; display: block; width: 100%; margin-top: 6px; padding: 8px 10px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); text-align: left; cursor: pointer; overflow: hidden; font-size: 14px; }
    #pollBox .opt .fill { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(91, 108, 255, .45); z-index: 0; }
    #pollBox .opt .txt { position: relative; z-index: 1; display: flex; justify-content: space-between; gap: 8px; }
    #pollBox .opt.mine { outline: 2px solid #3bff6a; }
    #pollBox .closeP { margin-top: 8px; font-size: 12px; padding: 4px 10px; border: none; border-radius: 8px; background: #d9435a; color: #fff; cursor: pointer; display: none; }
    body.isHost #pollBox .closeP { display: inline-block; }
    #bannedList, #banLogList { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
    #bannedList .row, #banLogList .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; background: var(--panel2); padding: 4px 8px; border-radius: 8px; }
    #bannedList .row button { font-size: 12px; padding: 3px 8px; }
    #hostBtn { display: none; }
    body.isHost #hostBtn { display: inline-block; }
    .msg.whisperMsg { background: #4a2d6b; border: 1px dashed #c9a3ff; }
    body.light .msg.whisperMsg { background: #efe2ff; }
    .whisperTag { font-size: 12px; opacity: .85; font-style: italic; }
    #whisperRow { display: flex; gap: 6px; padding: 6px 10px 0; align-items: center; font-size: 13px; }
    #whisperTo { flex: 1; min-width: 0; padding: 6px; border-radius: 8px; border: none; background: var(--input-bg); color: var(--input-text); }
    #colorPick { width: 44px; height: 38px; padding: 0; border: none; border-radius: 8px; background: transparent; cursor: pointer; }
    #colorRow { display: flex; gap: 8px; align-items: center; font-size: 15px; }
    #soundPanel { display: none; position: absolute; bottom: 62px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px; gap: 8px; flex-wrap: wrap; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; max-width: 300px; }
    #soundPanel button { font-size: 14px; padding: 8px 12px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); cursor: pointer; }
    #soundBtn { display: none; }
    #dlBtn { display: none; }
    body.isHost #dlBtn { display: inline-block; }
    #videos { min-height: 0; }
    #controls { flex-shrink: 0; }
    #controls button { padding: 8px 12px; font-size: 14px; }
    @media (max-width: 700px) { #chat { position: fixed; right: 0; top: 0; bottom: 0; width: 85%; z-index: 5; } .village { height: 150px; } }
  </style
  <body>

  <div id="timer">Meeting time: 0:00</div>
  <button id="themeBtn">Light mode</button>
  <div id="toasts"></div>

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
      <input id="hunterCode" placeholder="Special code for Hunter" style="display:none">
      <input id="modCode" placeholder="Your mod code" style="display:none">
      <label class="remember"><input type="checkbox" id="remember"> Remember me</label>
      <div id="colorRow"><span>Name color</span><input type="color" id="colorPick" value="#5b6cff"><label class="remember"><input type="checkbox" id="useColor"> Use it</label></div>
      <select id="room">
        <option value="room1">Room 1</option>
        <option value="room2">Room 2</option>
        <option value="room3">Room 3 (code needed)</option>
      </select>
      <input id="code" placeholder="Room 3 code" style="display:none">
      <div id="roomList"></div>
      <div id="error"></div>
      <button class="btn" id="go">Join call</button>
      <button class="btn alt" id="chatOnly">Chat only</button>
    </div>
  </div>

  <div id="call">
    <div id="main">
      <div id="callSnow"></div>
      <div id="callLights"></div>
      <div id="countdown"></div>
      <div id="santaBanner"></div>
      <div id="announceBanner"></div>
      <div id="pollBox"><div class="q" id="pollQ"></div><div id="pollOpts"></div><button class="closeP" id="pollClose">Close poll</button></div>
      <div id="videos"></div>
      <div id="controls">
        <div id="emojiPicker"></div>
        <div id="soundPanel">
          <button data-snd="airhorn">Airhorn</button>
          <button data-snd="applause">Applause</button>
          <button data-snd="trombone">Sad trombone</button>
          <button data-snd="drumroll">Drumroll</button>
          <button data-snd="bell">Sleigh bell</button>
          <button data-snd="laugh">Laugh</button>
        </div>
        <div id="bgPanel">
          <button id="bgNone">No background</button>
          <button id="bgBlur">Blur background</button>
          <label>Upload image<input type="file" id="bgFile" accept="image/*" style="display:none"></label>
          <div id="bgGallery" style="display:flex;flex-wrap:wrap;gap:8px;max-height:180px;overflow-y:auto;padding-top:6px"></div>
        </div>
        <div id="hostPanel">
          <button class="xBtn" id="hostClose" title="Close host controls">X</button>
          <button id="hpMute">Mute everyone</button>
          <button id="hpCam">Turn off everyone's cameras</button>
          <button id="hpShare">Block screen sharing for everyone</button>
          <button id="hpChat">Lock the chat for everyone</button>
          <button id="hpSanta">Pick a secret Santa</button>
          <button id="hpAnnounce">Send an announcement</button>
          <button id="hpPoll">Start a poll</button>
          <button class="hunterOnly" id="hpMod">Mod person</button>
          <button class="hunterOnly" id="hpUnmod">Unmod person</button>
          <button class="hunterOnly" id="hpRoomCode">Change Room 3 password</button>
          <button class="hunterOnly" id="hpSoundOn">Give soundboard to person</button>
          <button class="hunterOnly" id="hpSoundOff">Take soundboard from person</button>
          <div class="sectionTitle hunterOnly">Banned people</div>
          <div class="hunterOnly" id="bannedList"></div>
          <div class="sectionTitle hunterOnly">Ban log</div>
          <div class="hunterOnly" id="banLogList"></div>
        </div>
        <button id="mute">Mute</button>
        <button id="cam">Camera off</button>
        <button id="bgBtn">Background</button>
        <button id="share">Share screen</button>
        <button id="react">React</button>
        <button id="chatBtn">Chat</button>
        <button id="soundBtn">Soundboard</button>
        <button id="dlBtn">Download chat</button>
        <button id="hostBtn">Host controls</button>
        <button class="leave" id="leave">Leave</button>
      </div>
    </div>
    <div id="chat">
      <div id="chatTitle"><button class="xBtn" id="chatClose" title="Close chat">X</button><​span class="titleText" id="chatTitleText">Chat<​/span></div>
      <div id="messages"></div>
      <div id="typing"></div>
      <div id="whisperRow"><span>Send to</span><select id="whisperTo"><option value="">Everyone</option></select></div>
      <form id="chatForm">
        <input id="chatInput" placeholder="Type a message" autocomplete="off" maxlength="500">
        <label id="picBtn" title="Send a picture">📷<input type="file" id="picFile" accept="image/*" style="display:none"></label>
        <button type="submit">Send</button>
      </form>
    </div>
  </div>
  <script src="https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/selfie_segmentation.js" crossorigin="anonymous"></script>
</head>
  <script>
    const roomSelect = document.getElementById("room");
    const codeInput = document.getElementById("code");
    const errorBox = document.getElementById("error");
    const nameInput = document.getElementById("name");
    const hunterCodeInput = document.getElementById("hunterCode");
    const modCodeInput = document.getElementById("modCode");
    const rememberBox = document.getElementById("remember");
    const videos = document.getElementById("videos");
    const chatPanel = document.getElementById("chat");
    const messagesBox = document.getElementById("messages");
    const typingBox = document.getElementById("typing");
    const shareBtn = document.getElementById("share");
    const themeBtn = document.getElementById("themeBtn");
    const toasts = document.getElementById("toasts");
    const picker = document.getElementById("emojiPicker");
    const bgPanel = document.getElementById("bgPanel");
    const hostPanel = document.getElementById("hostPanel");
    const timerEl = document.getElementById("timer");
    const colorPick = document.getElementById("colorPick");
    const useColor = document.getElementById("useColor");
    (function loadColor() {
      const c = localStorage.getItem("nameColor");
      if (c) { colorPick.value = c; useColor.checked = true; }
    })();
    const whisperNames = {};
    function myColor() {
      if (useColor.checked && rememberBox.checked) localStorage.setItem("nameColor", colorPick.value);
      else localStorage.removeItem("nameColor");
      return useColor.checked ? colorPick.value : "";
    }
    const EMOJIS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F389}", "\u{1F62E}", "\u{1F44F}", "\u{1F525}", "\u{1F384}"];

    // a random id saved in this browser, used for device bans
    function getDeviceId() {
      let d = localStorage.getItem("deviceId");
      if (!d) {
        d = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
        localStorage.setItem("deviceId", d);
      }
      return d;
    }
    const deviceId = getDeviceId();

    (function theme() {
      if (localStorage.getItem("theme") === "light") document.body.classList.add("light");
      themeBtn.textContent = document.body.classList.contains("light") ? "Dark mode" : "Light mode";
      themeBtn.onclick = () => {
        document.body.classList.toggle("light");
        const isLight = document.body.classList.contains("light");
        localStorage.setItem("theme", isLight ? "light" : "dark");
        themeBtn.textContent = isLight ? "Dark mode" : "Light mode";
      };
    })();

    (function remember() {
      const saved = localStorage.getItem("savedName");
      if (saved) { nameInput.value = saved; rememberBox.checked = true; }
    })();
    function saveNameIfWanted() {
      if (rememberBox.checked) { localStorage.setItem("savedName", nameInput.value.trim()); myColor(); }
      else { localStorage.removeItem("savedName"); localStorage.removeItem("hunterToken"); localStorage.removeItem("modToken"); localStorage.removeItem("nameColor"); }
    }

    // the Hunter code box shows for the name Hunter; the mod code box shows when the server says this name is modded
    let nameIsModded = false;
    function updateHunterBox() {
      const isH = nameInput.value.trim() === "Hunter";
      const haveToken = !!localStorage.getItem("hunterToken");
      hunterCodeInput.style.display = (isH && !haveToken) ? "block" : "none";
    }
    function updateModBox() {
      const haveToken = !!localStorage.getItem("modToken");
      modCodeInput.style.display = (nameIsModded && !haveToken) ? "block" : "none";
    }
    nameInput.addEventListener("input", () => { updateHunterBox(); checkModName(); });
    updateHunterBox();
    hunterCodeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });
    modCodeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });

    // ask the server (over the small watcher connection) whether the typed name is a modded name
    let modCheckTimer = null;
    function checkModName() {
      clearTimeout(modCheckTimer);
      modCheckTimer = setTimeout(() => {
        const n = nameInput.value.trim();
        if (window.__peek && window.__peek.readyState === 1 && n) window.__peek.send(JSON.stringify({ type: "checkmod", name: n }));
        else { nameIsModded = false; updateModBox(); }
      }, 300);
    }

    (function decorate() {
      const lights = document.getElementById("lights");
      for (let i = 0; i < 28; i++) { const b = document.createElement("div"); b.className = "bulb"; lights.appendChild(b); }
      const snow = document.getElementById("snow");
      for (let i = 0; i < 70; i++) {
        const f = document.createElement("div");
        f.className = "flake";
        const size = 2 + Math.random() * 5;
        f.style.width = size + "px"; f.style.height = size + "px";
        f.style.left = Math.random() * 100 + "%";
        f.style.animationDuration = 6 + Math.random() * 9 + "s";
        f.style.animationDelay = -Math.random() * 12 + "s";
        snow.appendChild(f);
      }
    })();

    (function decorateCall() {
      const cl = document.getElementById("callLights");
      for (let i = 0; i < 28; i++) { const b = document.createElement("div"); b.className = "bulb"; cl.appendChild(b); }
      const cs = document.getElementById("callSnow");
      for (let i = 0; i < 50; i++) {
        const f = document.createElement("div");
        f.className = "flake";
        const size = 2 + Math.random() * 4;
        f.style.width = size + "px"; f.style.height = size + "px";
        f.style.left = Math.random() * 100 + "%";
        f.style.animationDuration = 7 + Math.random() * 9 + "s";
        f.style.animationDelay = -Math.random() * 12 + "s";
        cs.appendChild(f);
      }
    })();

    (function countdown() {
      const el = document.getElementById("countdown");
      function tick() {
        const now = new Date();
        let xmas = new Date(now.getFullYear(), 11, 25);
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const days = Math.round((xmas - today) / 86400000);
        if (days === 0) el.textContent = "\u{1F384} Merry Christmas! \u{1F384}";
        else if (days < 0) {
          xmas = new Date(now.getFullYear() + 1, 11, 25);
          const d2 = Math.round((xmas - today) / 86400000);
          el.textContent = "\u{1F384} " + d2 + " days until Christmas";
        } else el.textContent = "\u{1F384} " + days + (days === 1 ? " day" : " days") + " until Christmas";
      }
      tick();
      setInterval(tick, 3600000);
    })();

    // meeting timer: counts up from when the room's call started (server sends the start time)
    let meetingStart = null, timerInterval = null;
    function fmtDuration(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      const mm = (h ? String(m).padStart(2, "0") : String(m));
      return (h ? h + ":" : "") + mm + ":" + String(sec).padStart(2, "0");
    }
    function startTimer(startMs) {
      meetingStart = startMs;
      timerEl.style.display = "block";
      clearInterval(timerInterval);
      const tick = () => { timerEl.textContent = "Meeting time: " + fmtDuration(Date.now() - meetingStart); };
      tick();
      timerInterval = setInterval(tick, 1000);
    }

    function showSanta(name) {
      const banner = document.getElementById("santaBanner");
      banner.textContent = "\u{1F385} Secret Santa: " + name + "! \u{1F381}";
      banner.style.display = "block";
      ding();
      const tiles = [...document.querySelectorAll(".tile")];
      tiles.forEach((t) => {
        const lab = t.querySelector(".label");
        if (lab && lab.textContent.indexOf(name) !== -1) {
          for (let i = 0; i < 5; i++) setTimeout(() => floatEmoji(t.id.replace("tile-", ""), i % 2 ? "\u{1F381}" : "\u{1F384}"), i * 250);
        }
      });
      setTimeout(() => { banner.style.display = "none"; }, 5000);
    }

    let announceTimer = null;
    function showAnnouncement(text) {
      const b = document.getElementById("announceBanner");
      b.textContent = "\u{1F4E2} " + text;
      b.style.display = "block";
      ding();
      clearTimeout(announceTimer);
      announceTimer = setTimeout(() => { b.style.display = "none"; }, 8000);
    }

    roomSelect.onchange = () => {
      codeInput.style.display = roomSelect.value === "room3" ? "block" : "none";
      errorBox.textContent = "";
    };

    const peers = {};
    let ws, rawStream, localStream, myId, myName = "", screenStream = null, chatOnlyMode = false;
    let isHost = false, isFullHost = false;
    let hostForced = { mute: false, cam: false, share: false, chat: false };
    let roomLocks = { mute: false, cam: false, share: false, chat: false };
    const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

    let audioCtx = null;
    function tone(freqs, vol) {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        const now = audioCtx.currentTime;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        freqs.forEach((f, i) => osc.frequency.setValueAtTime(f, now + i * 0.1));
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(vol, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1 * freqs.length + 0.3);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(now); osc.stop(now + 0.1 * freqs.length + 0.35);
      } catch (e) {}
    }
    const ding = () => tone([880, 1175], 0.25);
    const joinSound = () => tone([523, 784], 0.2);
    const leaveSound = () => tone([784, 523], 0.2);

    function colorFor(name) {
      let h = 0;
      for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
      return "hsl(" + h + ", 75%, 62%)";
    }

    function showToast(name, text) {
      const t = document.createElement("div");
      t.className = "toast";
      t.style.borderLeftColor = colorFor(name);
      const b = document.createElement("b");
      b.textContent = name; b.style.color = colorFor(name);
      const s = document.createElement("span");
      s.textContent = text.length > 80 ? text.slice(0, 80) + "..." : text;
      t.appendChild(b); t.appendChild(s);
      toasts.appendChild(t);
      setTimeout(() => t.remove(), 4100);
    }

    function floatEmoji(tileId, emoji) {
      const tile = document.getElementById("tile-" + tileId);
      if (!tile) return;
      const f = document.createElement("div");
      f.className = "float";
      f.textContent = emoji;
      f.style.left = 15 + Math.random() * 65 + "%";
      tile.appendChild(f);
      setTimeout(() => f.remove(), 2500);
    }
    function addHostBar(tile, id) {
      if (id === "me" || tile.querySelector(".hostBar")) return;
      const bar = document.createElement("div");
      bar.className = "hostBar";
      const defs = [["mute", "Mute"], ["cam", "Cam off"], ["share", "No share"], ["chat", "No chat"], ["kick", "Kick"], ["ban", "Ban"]];
      defs.forEach(([action, label]) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.dataset.action = action;
        b.onclick = () => {
          if (action === "kick") {
            if (confirm("Kick this person?")) ws.send(JSON.stringify({ type: "hostkick", target: id }));
          } else if (action === "ban") {
            if (confirm("Ban this person's device until you unban it?")) ws.send(JSON.stringify({ type: "hostban", target: id }));
          } else {
            const on = !b.classList.contains("on");
            b.classList.toggle("on", on);
            ws.send(JSON.stringify({ type: "hostforce", target: id, action, on }));
          }
        };
        bar.appendChild(b);
      });
      tile.appendChild(bar);
    }

    const camOffState = {};
    const micMutedState = {};
    function addTile(id, name, stream, muted, camOff) {
      let tile = document.getElementById("tile-" + id);
      if (!tile) {
        tile = document.createElement("div");
        tile.className = "tile";
        tile.id = "tile-" + id;
        tile.innerHTML = "<video autoplay playsinline></video><div class='avatar'><div></div></div><​span class='leavingBadge'>Leaving...<​/span><​span class='label'><​/span><​span class='micIcon'>\u{1F507}<​/span>";
        videos.appendChild(tile);
      }
      addHostBar(tile, id);
      const v = tile.querySelector("video");
      v.srcObject = stream;
      v.muted = !!muted;
      tile.querySelector(".label").textContent = name;
      const letter = tile.querySelector(".avatar div");
      const baseName = name.replace(" (you)", "").replace("You (sharing screen)", myName);
      letter.textContent = (baseName.trim()[0] || "?").toUpperCase();
      letter.style.background = colorFor(baseName);
      if (camOff !== undefined) camOffState[id] = camOff;
      tile.classList.toggle("camoff", !!camOffState[id]);
      tile.classList.toggle("muted", !!micMutedState[id]);
    }

    function removeTile(id) {
      const t = document.getElementById("tile-" + id);
      if (t) t.remove();
      delete camOffState[id];
      delete micMutedState[id];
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
      let leavingTimer = null;
      const setLeaving = (on) => {
        const tile = document.getElementById("tile-" + id);
        if (tile) tile.classList.toggle("leaving", on);
      };
      const checkState = () => {
        const s = pc.connectionState || pc.iceConnectionState;
        clearTimeout(leavingTimer);
        if (s === "disconnected" || s === "failed" || s === "closed") {
          leavingTimer = setTimeout(() => setLeaving(true), 800);
        } else {
          setLeaving(false);
        }
      };
      pc.onconnectionstatechange = checkState;
      pc.oniceconnectionstatechange = checkState;
      return pc;
    }

    // ---- speaking meter: measures YOUR microphone and tells everyone when you start or stop talking ----
    let meterCtx = null, meterTimer = null, iAmSpeaking = false;
    function startSpeakingMeter() {
      try {
        meterCtx = new (window.AudioContext || window.webkitAudioContext)();
        const src = meterCtx.createMediaStreamSource(new MediaStream([rawStream.getAudioTracks()[0]]));
        const analyser = meterCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        let quietFor = 0;
        meterTimer = setInterval(() => {
          const track = rawStream.getAudioTracks()[0];
          let loud = false;
          if (track && track.enabled) {
            analyser.getByteTimeDomainData(data);
            let peak = 0;
            for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i] - 128));
            loud = peak > 14;
          }
          if (loud) quietFor = 0; else quietFor += 100;
          const nowSpeaking = loud || (iAmSpeaking && quietFor < 400);
          if (nowSpeaking !== iAmSpeaking) {
            iAmSpeaking = nowSpeaking;
            const t = document.getElementById("tile-me");
            if (t) t.classList.toggle("speaking", iAmSpeaking);
            if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "speaking", on: iAmSpeaking }));
          }
        }, 100);
      } catch (e) {}
    }
    function sendMicState() {
      const t = rawStream && rawStream.getAudioTracks()[0];
      if (!t) return;
      micMutedState.me = !t.enabled;
      const tile = document.getElementById("tile-me");
      if (tile) tile.classList.toggle("muted", !t.enabled);
      if (!t.enabled && iAmSpeaking) {
        iAmSpeaking = false;
        if (tile) tile.classList.remove("speaking");
        ws.send(JSON.stringify({ type: "speaking", on: false }));
      }
      ws.send(JSON.stringify({ type: "micstate", off: !t.enabled }));
    }
    
    let bgMode = "none", bgImage = null, segmenter = null, bgCanvas = null, bgCtx = null, bgVideo = null, bgRunning = false, bgOutStream = null;
    function setOutgoingVideo(track) {
      Object.values(peers).forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
        if (sender) sender.replaceTrack(track);
      });
    }
    function currentCameraTrack() {
      return bgOutStream ? bgOutStream.getVideoTracks()[0] : rawStream.getVideoTracks()[0];
    }
    async function startBackground(mode) {
      bgMode = mode;
      if (mode === "none") {
        bgRunning = false;
        bgOutStream = null;
        localStream = new MediaStream([rawStream.getVideoTracks()[0], rawStream.getAudioTracks()[0]]);
        if (!screenStream) setOutgoingVideo(rawStream.getVideoTracks()[0]);
        addTile("me", myName + " (you)", localStream, true);
        return;
      }
      if (typeof SelfieSegmentation === "undefined") { showToast("Background", "Background tool could not load."); return; }
      if (!segmenter) {
        segmenter = new SelfieSegmentation({ locateFile: (f) => "https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/" + f });
        segmenter.setOptions({ modelSelection: 1 });
        segmenter.onResults(drawBackgroundFrame);
        bgVideo = document.createElement("video");
        bgVideo.muted = true; bgVideo.playsInline = true;
        bgVideo.srcObject = new MediaStream([rawStream.getVideoTracks()[0]]);
        await bgVideo.play();
        bgCanvas = document.createElement("canvas");
        bgCanvas.width = 640; bgCanvas.height = 480;
        bgCtx = bgCanvas.getContext("2d");
      }
      bgOutStream = bgCanvas.captureStream(24);
      localStream = new MediaStream([bgOutStream.getVideoTracks()[0], rawStream.getAudioTracks()[0]]);
      if (!screenStream) setOutgoingVideo(bgOutStream.getVideoTracks()[0]);
      addTile("me", myName + " (you)", localStream, true);
      if (!bgRunning) { bgRunning = true; bgLoop(); }
    }
    async function bgLoop() {
      if (!bgRunning) return;
      try { await segmenter.send({ image: bgVideo }); } catch (e) {}
      requestAnimationFrame(bgLoop);
    }
    function drawBackgroundFrame(results) {
      const w = bgCanvas.width, h = bgCanvas.height;
      bgCtx.save();
      bgCtx.clearRect(0, 0, w, h);
      bgCtx.drawImage(results.segmentationMask, 0, 0, w, h);
      bgCtx.globalCompositeOperation = "source-in";
      bgCtx.drawImage(results.image, 0, 0, w, h);
      bgCtx.globalCompositeOperation = "destination-over";
      if (bgMode === "image" && bgImage) bgCtx.drawImage(bgImage, 0, 0, w, h);
      else { bgCtx.filter = "blur(14px)"; bgCtx.drawImage(results.image, 0, 0, w, h); bgCtx.filter = "none"; }
      bgCtx.restore();
    }

    // ---- saved background gallery: pictures live in THIS browser only (IndexedDB), nobody else can see them ----
    function openGalleryDb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open("friendsCallGallery", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("pics", { keyPath: "id", autoIncrement: true });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    async function galleryAll() {
      try {
        const db = await openGalleryDb();
        return await new Promise((resolve) => {
          const r = db.transaction("pics").objectStore("pics").getAll();
          r.onsuccess = () => resolve(r.result || []);
          r.onerror = () => resolve([]);
        });
      } catch (e) { return []; }
    }
    async function galleryAdd(dataUrl) {
      try {
        const db = await openGalleryDb();
        await new Promise((resolve) => {
          const tx = db.transaction("pics", "readwrite");
          tx.objectStore("pics").add({ data: dataUrl });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch (e) {}
    }
    async function galleryDelete(id) {
      try {
        const db = await openGalleryDb();
        await new Promise((resolve) => {
          const tx = db.transaction("pics", "readwrite");
          tx.objectStore("pics").delete(id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch (e) {}
    }
    // shrink each upload to 640 by 480 so the gallery stays small
    function shrinkImage(file) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement("canvas");
          c.width = 640; c.height = 480;
          c.getContext("2d").drawImage(img, 0, 0, 640, 480);
          resolve(c.toDataURL("image/jpeg", 0.8));
        };
        img.src = URL.createObjectURL(file);
      });
    }
    async function renderGallery() {
      const box = document.getElementById("bgGallery");
      box.innerHTML = "";
      const pics = await galleryAll();
      pics.forEach((p) => {
        const wrap = document.createElement("div");
        wrap.className = "thumbWrap";
        const im = document.createElement("img");
        im.src = p.data;
        im.className = "thumb";
        im.onclick = () => {
          const i = new Image();
          i.onload = () => { bgImage = i; startBackground("image"); bgPanel.style.display = "none"; };
          i.src = p.data;
        };
        const x = document.createElement("button");
        x.className = "thumbX";
        x.textContent = "X";
        x.onclick = async (ev) => { ev.stopPropagation(); await galleryDelete(p.id); renderGallery(); };
        wrap.appendChild(im); wrap.appendChild(x);
        box.appendChild(wrap);
      });
    }
    document.getElementById("bgBtn").onclick = () => {
      const opening = bgPanel.style.display !== "flex";
      bgPanel.style.display = opening ? "flex" : "none";
      if (opening) renderGallery();
    };
    document.getElementById("bgNone").onclick = () => { startBackground("none"); bgPanel.style.display = "none"; };
    document.getElementById("bgBlur").onclick = () => { startBackground("blur"); bgPanel.style.display = "none"; };
    document.getElementById("bgFile").onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      const small = await shrinkImage(file);
      await galleryAdd(small);
      renderGallery();
    };

    const msgEls = {};
    function addMessage(m) {
      const div = document.createElement("div");
      div.className = "msg";
      const who = document.createElement("b");
      who.textContent = m.name + ": ";
      who.style.color = m.color || colorFor(m.name);
      const text = document.createElement("span");
      text.textContent = m.text || "";
      let pic = null;
      if (m.image) {
        pic = document.createElement("img");
        pic.src = m.image;
        pic.onload = () => { messagesBox.scrollTop = messagesBox.scrollHeight; };
      }
      const rb = document.createElement("button");
      rb.className = "reactBtn";
      rb.textContent = "\u{1F642}";
      rb.title = "React";
      const reacts = document.createElement("div");
      reacts.className = "msgReacts";
      const mini = document.createElement("div");
      mini.className = "miniPicker";
      EMOJIS.forEach((em) => {
        const eb = document.createElement("button");
        eb.textContent = em;
        eb.onclick = (ev) => {
          ev.stopPropagation();
          ws.send(JSON.stringify({ type: "msgreact", msgId: m.msgId, emoji: em }));
          mini.style.display = "none";
        };
        mini.appendChild(eb);
      });
      rb.onclick = (ev) => {
        ev.stopPropagation();
        const open = mini.style.display === "flex";
        document.querySelectorAll(".miniPicker").forEach((p) => { p.style.display = "none"; });
        mini.style.display = open ? "none" : "flex";
      };
      div.appendChild(who); div.appendChild(text); if (pic) div.appendChild(pic); div.appendChild(rb); div.appendChild(mini); div.appendChild(reacts);
      messagesBox.appendChild(div);
      messagesBox.scrollTop = messagesBox.scrollHeight;
      msgEls[m.msgId] = { reacts, counts: {} };
      (m.reacts || []).forEach((r) => applyMsgReact(m.msgId, r.emoji, r.count));
    }
    function applyMsgReact(msgId, emoji, count) {
      const entry = msgEls[msgId];
      if (!entry) return;
      entry.counts[emoji] = count;
      entry.reacts.textContent = Object.keys(entry.counts).map((e) => e + " " + entry.counts[e]).join("   ");
    }

    async function startShare() {
      if (roomLocks.share || hostForced.share) { showToast("Host", "Screen sharing is turned off for you."); return; }
      try { screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true }); } catch (e) { return; }
      const screenTrack = screenStream.getVideoTracks()[0];
      setOutgoingVideo(screenTrack);
      addTile("me", "You (sharing screen)", new MediaStream([screenTrack]), true, false);
      shareBtn.textContent = "Stop sharing";
      screenTrack.onended = stopShare;
    }
    function stopShare() {
      if (!screenStream) return;
      screenStream.getTracks().forEach((t) => t.stop());
      screenStream = null;
      setOutgoingVideo(currentCameraTrack());
      addTile("me", myName + " (you)", localStream, true, !rawStream.getVideoTracks()[0].enabled);
      shareBtn.textContent = "Share screen";
    }

    function leaveCall() {
      Object.keys(peers).forEach((id) => { peers[id].close(); delete peers[id]; });
      bgRunning = false;
      clearInterval(meterTimer);
      if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
      if (rawStream) rawStream.getTracks().forEach((t) => t.stop());
      if (ws) { ws.onclose = null; ws.close(); }
      location.reload();
    }

    function connect(name, wantCall) {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(proto + "://" + location.host);
      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: "join", room: roomSelect.value, name,
          code: codeInput.value.trim(),
          hunterCode: hunterCodeInput.value.trim(),
          hunterToken: localStorage.getItem("hunterToken") || "",
          modCode: modCodeInput.value.trim(),
          modToken: localStorage.getItem("modToken") || "",
          deviceId,
          color: myColor(),
          chatOnly: !wantCall
        }));
      };
      ws.onclose = () => { if (document.getElementById("call").style.display === "flex") location.reload(); };
      ws.onmessage = onServerMessage;
    }

    async function joinCall() {
      const name = nameInput.value.trim();
      if (!name) return;
      myName = name; saveNameIfWanted(); chatOnlyMode = false;
      errorBox.textContent = "";
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      } catch (e) {
        errorBox.textContent = "Allow camera and microphone to join.";
        return;
      }
      localStream = rawStream;
      connect(name, true);
    }

    function joinChatOnly() {
      const name = nameInput.value.trim();
      if (!name) return;
      myName = name; saveNameIfWanted(); chatOnlyMode = true;
      errorBox.textContent = "";
      connect(name, false);
    }

    function showRoomList(rooms) {
      const el = document.getElementById("roomList");
      el.innerHTML = "";
      ["room1", "room2", "room3"].forEach((r, i) => {
        const who = rooms[r] || [];
        const line = document.createElement("div");
        line.textContent = "Room " + (i + 1) + ": " + (who.length ? who.length + " in call (" + who.join(", ") + ")" : "empty");
        el.appendChild(line);
      });
    }
    function applyForce(action, on) {
      hostForced[action] = on;
      if (action === "mute" && rawStream) {
        const t = rawStream.getAudioTracks()[0];
        if (on) { t.enabled = false; document.getElementById("mute").textContent = "Unmute"; sendMicState(); showToast("Host", "You were muted by the host."); }
        else showToast("Host", "You can unmute yourself again.");
      }
      if (action === "cam" && rawStream) {
        const t = rawStream.getVideoTracks()[0];
        if (on) {
          t.enabled = false;
          document.getElementById("cam").textContent = "Camera on";
          addTile("me", myName + " (you)", localStream, true, true);
          ws.send(JSON.stringify({ type: "camstate", off: true }));
          showToast("Host", "Your camera was turned off by the host.");
        } else showToast("Host", "You can turn your camera on again.");
      }
      if (action === "share") {
        if (on && screenStream) stopShare();
        showToast("Host", on ? "Screen sharing is turned off for you." : "You can share your screen again.");
      }
      if (action === "chat") {
        showToast("Host", on ? "Chat is turned off for you." : "You can chat again.");
      }
    }

    function chatBlocked() {
      return !isHost && (hostForced.chat || roomLocks.chat);
    }
    
    function renderBanned(list) {
      const box = document.getElementById("bannedList");
      box.innerHTML = "";
      if (!list.length) { box.textContent = "Nobody is banned."; return; }
      list.forEach((b) => {
        const row = document.createElement("div");
        row.className = "row";
        const s = document.createElement("span");
        s.textContent = b.name;
        const btn = document.createElement("button");
        btn.textContent = "Unban";
        btn.onclick = () => ws.send(JSON.stringify({ type: "hostunban", deviceId: b.deviceId }));
        row.appendChild(s); row.appendChild(btn);
        box.appendChild(row);
      });
    }
    function renderBanLog(list) {
      const box = document.getElementById("banLogList");
      box.innerHTML = "";
      if (!list.length) { box.textContent = "Nothing yet."; return; }
      list.slice().reverse().forEach((e) => {
        const row = document.createElement("div");
        row.className = "row";
        row.textContent = e.action + ": " + e.name + " (" + new Date(e.at).toLocaleString() + ")";
        box.appendChild(row);
      });
    }

    function renderPoll(p) {
      const box = document.getElementById("pollBox");
      if (!p) { box.style.display = "none"; return; }
      box.style.display = "block";
      document.getElementById("pollQ").textContent = p.question;
      const opts = document.getElementById("pollOpts");
      opts.innerHTML = "";
      const total = p.counts.reduce((a, b) => a + b, 0);
      p.options.forEach((o, i) => {
        const btn = document.createElement("button");
        btn.className = "opt" + (p.myVote === i ? " mine" : "");
        const pct = total ? Math.round((p.counts[i] / total) * 100) : 0;
        const fill = document.createElement("div");
        fill.className = "fill";
        fill.style.width = pct + "%";
        const txt = document.createElement("div");
        txt.className = "txt";
        const a = document.createElement("span"); a.textContent = o;
        const b = document.createElement("span"); b.textContent = p.counts[i] + " (" + pct + "%)";
        txt.appendChild(a); txt.appendChild(b);
        btn.appendChild(fill); btn.appendChild(txt);
        btn.onclick = () => ws.send(JSON.stringify({ type: "pollvote", option: i }));
        opts.appendChild(btn);
      });
    }

    async function onServerMessage(event) {
      const msg = JSON.parse(event.data);

      if (msg.type === "rooms") { showRoomList(msg.rooms); return; }

      if (msg.type === "error") {
        errorBox.textContent = msg.message;
        if (msg.clearToken) { localStorage.removeItem("hunterToken"); updateHunterBox(); }
        if (msg.clearModToken) { localStorage.removeItem("modToken"); updateModBox(); }
        if (msg.needModCode) { nameIsModded = true; updateModBox(); }
        if (rawStream) rawStream.getTracks().forEach((t) => t.stop());
        ws.onclose = null; ws.close();
        return;
      }

      if (msg.type === "kicked") { alert("You were removed from the call by the host."); leaveCall(); return; }
      if (msg.type === "banned") { alert("You have been banned by the host."); leaveCall(); return; }
      if (msg.type === "santa") { showSanta(msg.name); return; }
      if (msg.type === "announce") { showAnnouncement(msg.text); return; }
      if (msg.type === "force") { applyForce(msg.action, !!msg.on); return; }
      if (msg.type === "bans") { renderBanned(msg.banned); renderBanLog(msg.log); return; }
      if (msg.type === "poll") { renderPoll(msg.poll); return; }
      if (msg.type === "hunterToken") { if (rememberBox.checked) localStorage.setItem("hunterToken", msg.token); return; }
      if (msg.type === "modToken") { if (rememberBox.checked) localStorage.setItem("modToken", msg.token); return; }
      if (msg.type === "modcheck") { nameIsModded = !!msg.modded; updateModBox(); return; }
      if (msg.type === "modnotice") { showToast("Host", msg.text); return; }
      if (msg.type === "soundperm") {
        canSound = !!msg.on;
        soundBtn.style.display = canSound ? "inline-block" : "none";
        if (msg.on) showToast("Host", "You can use the soundboard now.");
        return;
      }
      if (msg.type === "playsound") { playSoundId(msg.sound); showToast(msg.from, "played a sound"); return; }
      if (msg.type === "whisper") { addWhisper(msg); if (msg.fromId !== myId) { ding(); if (chatPanel.style.display !== "flex") showToast(msg.from + " (private)", msg.text); } return; }
      if (msg.type === "chatlog") { saveChatFile(msg.text, msg.room); return; }

      if (msg.type === "locks") {
        const before = roomLocks;
        roomLocks = msg.locks;
        if (!isHost) {
          if (roomLocks.mute && !before.mute && rawStream) {
            rawStream.getAudioTracks()[0].enabled = false;
            document.getElementById("mute").textContent = "Unmute";
            sendMicState();
            showToast("Host", "Everyone was muted by the host.");
          }
          if (roomLocks.cam && !before.cam && rawStream) {
            rawStream.getVideoTracks()[0].enabled = false;
            document.getElementById("cam").textContent = "Camera on";
            addTile("me", myName + " (you)", localStream, true, true);
            ws.send(JSON.stringify({ type: "camstate", off: true }));
            showToast("Host", "Everyone's cameras were turned off by the host.");
          }
          if (roomLocks.share && !before.share) {
            if (screenStream) stopShare();
            showToast("Host", "Screen sharing was turned off for everyone.");
          }
          if (roomLocks.chat && !before.chat) showToast("Host", "The chat was locked by the host.");
          if (!roomLocks.chat && before.chat) showToast("Host", "The chat was unlocked.");
        }
        const names = { mute: "hpMute", cam: "hpCam", share: "hpShare", chat: "hpChat" };
        Object.keys(names).forEach((k) => document.getElementById(names[k]).classList.toggle("on", !!roomLocks[k]));
        return;
      }

      if (msg.type === "joined") {
        myId = msg.id;
        isHost = !!msg.host;
        isFullHost = !!msg.fullHost;
        if (isHost) document.body.classList.add("isHost");
        if (isFullHost) document.body.classList.add("isFullHost");
        roomLocks = msg.locks || roomLocks;
        document.getElementById("join").style.display = "none";
        document.getElementById("call").style.display = "flex";
        document.getElementById("chatTitleText").textContent = "Chat - " + roomSelect.options[roomSelect.selectedIndex].text;
        startTimer(msg.startedAt || Date.now());
        if (msg.poll) renderPoll(msg.poll);
        if (chatOnlyMode) {
          chatPanel.style.display = "flex";
          chatPanel.style.width = "100%";
          document.getElementById("main").style.display = "none";
          const back = document.createElement("button");
          back.textContent = "Back";
          back.style.cssText = "margin:10px;padding:8px 14px;border:none;border-radius:8px;background:#d9435a;color:#fff;cursor:pointer;";
          back.onclick = leaveCall;
          chatPanel.insertBefore(back, chatPanel.firstChild);
        } else {
          if (!navigator.mediaDevices.getDisplayMedia) shareBtn.style.display = "none";
          rawStream.getVideoTracks()[0].enabled = false;
          rawStream.getAudioTracks()[0].enabled = false;
          document.getElementById("cam").textContent = "Camera on";
          document.getElementById("mute").textContent = "Unmute";
          micMutedState.me = true;
          addTile("me", myName + " (you)", localStream, true, true);
          ws.send(JSON.stringify({ type: "camstate", off: true }));
          ws.send(JSON.stringify({ type: "micstate", off: true }));
          startSpeakingMeter();
        }
        (msg.history || []).forEach(addMessage);
        (msg.peers || []).forEach((p) => { whisperNames[p.id] = p.name; });
        refreshWhisperList();
        if (!chatOnlyMode) {
          for (const p of msg.peers) {
            if (p.camOff !== undefined) camOffState[p.id] = p.camOff;
            micMutedState[p.id] = p.micOff !== false;
            const pc = makePeer(p.id, p.name);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(JSON.stringify({ type: "offer", to: p.id, offer }));
          }
        }
      }

      if (msg.type === "chat") {
        addMessage(msg);
        if (msg.fromId !== myId) {
          ding();
          if (chatPanel.style.display !== "flex") showToast(msg.name, msg.text || "sent a picture");
        }
      }

      if (msg.type === "msgreact") applyMsgReact(msg.msgId, msg.emoji, msg.count);

      if (msg.type === "typing") {
        typingBox.textContent = msg.names.length ? msg.names.join(", ") + (msg.names.length > 1 ? " are typing..." : " is typing...") : "";
      }

      if (msg.type === "camstate") {
        const tile = document.getElementById("tile-" + msg.id);
        camOffState[msg.id] = msg.off;
        if (tile) tile.classList.toggle("camoff", !!msg.off);
      }

      if (msg.type === "micstate") {
        const tile = document.getElementById("tile-" + msg.id);
        micMutedState[msg.id] = !!msg.off;
        if (tile) {
          tile.classList.toggle("muted", !!msg.off);
          if (msg.off) tile.classList.remove("speaking");
        }
      }

      if (msg.type === "speaking") {
        const tile = document.getElementById("tile-" + msg.id);
        if (tile) tile.classList.toggle("speaking", !!msg.on);
      }

      if (msg.type === "peerjoined") { joinSound(); whisperNames[msg.id] = msg.name; refreshWhisperList(); }

      if (msg.type === "react") floatEmoji(msg.fromId === myId ? "me" : msg.fromId, msg.emoji);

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
      if (msg.type === "left") { removeTile(msg.id); leaveSound(); delete whisperNames[msg.id]; refreshWhisperList(); }
    }
    
    EMOJIS.forEach((em) => {
      const b = document.createElement("button");
      b.textContent = em;
      b.onclick = () => { ws.send(JSON.stringify({ type: "react", emoji: em })); picker.style.display = "none"; };
      picker.appendChild(b);
    });
    document.getElementById("react").onclick = () => { picker.style.display = picker.style.display === "flex" ? "none" : "flex"; };

    document.getElementById("go").onclick = joinCall;
    document.getElementById("chatOnly").onclick = joinChatOnly;
    nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });
    codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });

    document.getElementById("mute").onclick = (e) => {
      const t = rawStream.getAudioTracks()[0];
      if (!t.enabled && !isHost && (hostForced.mute || roomLocks.mute)) { showToast("Host", "The host has muted you."); return; }
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Mute" : "Unmute";
      sendMicState();
    };
    document.getElementById("cam").onclick = (e) => {
      const t = rawStream.getVideoTracks()[0];
      if (!t.enabled && !isHost && (hostForced.cam || roomLocks.cam)) { showToast("Host", "The host has turned your camera off."); return; }
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Camera off" : "Camera on";
      addTile("me", myName + " (you)", localStream, true, !t.enabled);
      ws.send(JSON.stringify({ type: "camstate", off: !t.enabled }));
    };
    shareBtn.onclick = () => { if (screenStream) stopShare(); else startShare(); };
    document.getElementById("chatBtn").onclick = () => {
      chatPanel.style.display = chatPanel.style.display === "flex" ? "none" : "flex";
      if (chatPanel.style.display === "flex") {
        messagesBox.scrollTop = messagesBox.scrollHeight;
        document.getElementById("chatInput").focus();
      }
    };

    document.getElementById("hpSanta").onclick = () => { ws.send(JSON.stringify({ type: "hostsanta" })); hostPanel.style.display = "none"; };
    document.getElementById("hpAnnounce").onclick = () => {
      const text = prompt("What should the announcement say?");
      if (text && text.trim()) ws.send(JSON.stringify({ type: "hostannounce", text: text.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hpPoll").onclick = () => {
      const q = prompt("Poll question?");
      if (!q || !q.trim()) return;
      const o = prompt("Options, separated by commas (2 to 6). Example: Pizza, Tacos, Burgers");
      if (!o) return;
      const options = o.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 6);
      if (options.length < 2) { showToast("Poll", "A poll needs at least 2 options."); return; }
      ws.send(JSON.stringify({ type: "hostpoll", question: q.trim(), options }));
      hostPanel.style.display = "none";
    };
    document.getElementById("pollClose").onclick = () => ws.send(JSON.stringify({ type: "hostpollclose" }));
    document.getElementById("hpRoomCode").onclick = () => {
      const c = prompt("New Room 3 password (letters or numbers):");
      if (c && c.trim()) { ws.send(JSON.stringify({ type: "hostroomcode", code: c.trim() })); showToast("Host", "Room 3 password changed."); }
    };
    // Mod person: type the name; that person must then set their own code the next time they join with it
    document.getElementById("hpMod").onclick = () => {
      const n = prompt("What name do you want to mod?");
      if (n && n.trim()) ws.send(JSON.stringify({ type: "hostmod", name: n.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hpUnmod").onclick = () => {
      const n = prompt("What name do you want to unmod?");
      if (n && n.trim()) ws.send(JSON.stringify({ type: "hostunmod", name: n.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hostBtn").onclick = () => { hostPanel.style.display = hostPanel.style.display === "flex" ? "none" : "flex"; };
    [["hpMute", "mute"], ["hpCam", "cam"], ["hpShare", "share"], ["hpChat", "chat"]].forEach(([btnId, key]) => {
      document.getElementById(btnId).onclick = () => {
        ws.send(JSON.stringify({ type: "hostlock", key, on: !roomLocks[key] }));
      };
    });

    // ---- soundboard sounds, made in code ----
    let canSound = false;
    function playSoundId(id) {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = audioCtx;
        const t0 = ctx.currentTime;
        const master = ctx.createGain();
        master.gain.value = 0.35;
        master.connect(ctx.destination);
        const note = (type, f1, f2, start, dur, vol) => {
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.type = type;
          o.frequency.setValueAtTime(f1, t0 + start);
          if (f2) o.frequency.linearRampToValueAtTime(f2, t0 + start + dur);
          g.gain.setValueAtTime(vol, t0 + start);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
          o.connect(g); g.connect(master);
          o.start(t0 + start); o.stop(t0 + start + dur + 0.05);
        };
        const noise = (start, dur, vol, hp) => {
          const len = Math.floor(ctx.sampleRate * dur);
          const buf = ctx.createBuffer(1, len, ctx.sampleRate);
          const d = buf.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
          const s = ctx.createBufferSource(); s.buffer = buf;
          const f = ctx.createBiquadFilter(); f.type = "highpass"; f.frequency.value = hp;
          const g = ctx.createGain();
          g.gain.setValueAtTime(vol, t0 + start);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
          s.connect(f); f.connect(g); g.connect(master);
          s.start(t0 + start);
        };
        if (id === "airhorn") { note("sawtooth", 440, 0, 0, 0.9, 0.5); note("sawtooth", 554, 0, 0, 0.9, 0.4); note("sawtooth", 659, 0, 0, 0.9, 0.4); }
        if (id === "applause") { for (let i = 0; i < 14; i++) noise(i * 0.12, 0.18, 0.5, 1500); }
        if (id === "trombone") { note("sawtooth", 311, 311, 0, 0.5, 0.5); note("sawtooth", 294, 294, 0.5, 0.5, 0.5); note("sawtooth", 277, 277, 1.0, 0.5, 0.5); note("sawtooth", 262, 180, 1.5, 1.2, 0.5); }
        if (id === "drumroll") { for (let i = 0; i < 24; i++) noise(i * 0.08, 0.09, 0.45, 200); noise(1.95, 0.5, 0.8, 100); }
        if (id === "bell") { for (let i = 0; i < 6; i++) { note("sine", 1568, 0, i * 0.12, 0.4, 0.35); note("sine", 2093, 0, i * 0.12, 0.3, 0.2); } }
        if (id === "laugh") { for (let i = 0; i < 5; i++) note("square", 420 - i * 20, 300 - i * 20, i * 0.2, 0.15, 0.3); }
      } catch (e) {}
    }
    const soundBtn = document.getElementById("soundBtn");
    const soundPanel = document.getElementById("soundPanel");
    soundBtn.onclick = () => { soundPanel.style.display = soundPanel.style.display === "flex" ? "none" : "flex"; };
    soundPanel.querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        if (!canSound) return;
        ws.send(JSON.stringify({ type: "playsound", sound: b.dataset.snd }));
        soundPanel.style.display = "none";
      };
    });

    // ---- private messages ----
    const whisperTo = document.getElementById("whisperTo");
    function refreshWhisperList() {
      const keep = whisperTo.value;
      whisperTo.innerHTML = "";
      const all = document.createElement("option");
      all.value = ""; all.textContent = "Everyone";
      whisperTo.appendChild(all);
      Object.keys(whisperNames).forEach((id) => {
        const o = document.createElement("option");
        o.value = id; o.textContent = "Only " + whisperNames[id];
        whisperTo.appendChild(o);
      });
      whisperTo.value = whisperNames[keep] ? keep : "";
    }
    function addWhisper(m) {
      const div = document.createElement("div");
      div.className = "msg whisperMsg";
      const tag = document.createElement("div");
      tag.className = "whisperTag";
      tag.textContent = m.fromId === myId ? "Private to " + m.to : "Private from " + m.from;
      const who = document.createElement("b");
      who.textContent = m.from + ": ";
      who.style.color = m.color || colorFor(m.from);
      const text = document.createElement("span");
      text.textContent = m.text;
      div.appendChild(tag); div.appendChild(who); div.appendChild(text);
      messagesBox.appendChild(div);
      messagesBox.scrollTop = messagesBox.scrollHeight;
    }

    // ---- chat download (hosts and mods) ----
    document.getElementById("dlBtn").onclick = () => ws.send(JSON.stringify({ type: "downloadchat" }));
    function saveChatFile(text, room) {
      const blob = new Blob([text], { type: "text/plain" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "friends-call-" + room + "-chat.txt";
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    // ---- Hunter picks who gets the soundboard ----
    document.getElementById("hpSoundOn").onclick = () => {
      const n = prompt("Whose name gets the soundboard?");
      if (n && n.trim()) ws.send(JSON.stringify({ type: "hostsoundon", name: n.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hpSoundOff").onclick = () => {
      const n = prompt("Whose soundboard do you want to take away?");
      if (n && n.trim()) ws.send(JSON.stringify({ type: "hostsoundoff", name: n.trim() }));
      hostPanel.style.display = "none";
    };

    // ---- send chat as a private message when a person is picked ----
    document.getElementById("chatForm").addEventListener("submit", (e) => {
      const to = whisperTo.value;
      if (!to) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (chatBlocked()) { showToast("Host", "Chat is turned off for you."); return; }
      const input = document.getElementById("chatInput");
      const text = input.value.trim();
      if (!text) return;
      ws.send(JSON.stringify({ type: "whisper", to, text }));
      input.value = "";
    }, true);

    let typingTimer = null, iAmTyping = false;
    document.getElementById("chatInput").addEventListener("input", () => {
      if (chatBlocked()) return;
      if (!iAmTyping) { iAmTyping = true; ws.send(JSON.stringify({ type: "typing", on: true })); }
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { iAmTyping = false; ws.send(JSON.stringify({ type: "typing", on: false })); }, 1800);
    });
    document.getElementById("chatForm").onsubmit = (e) => {
      e.preventDefault();
      if (chatBlocked()) { showToast("Host", "Chat is turned off for you."); return; }
      const input = document.getElementById("chatInput");
      const text = input.value.trim();
      if (!text) return;
      ws.send(JSON.stringify({ type: "chat", text }));
      input.value = "";
      iAmTyping = false;
      ws.send(JSON.stringify({ type: "typing", on: false }));
    };
    document.getElementById("picFile").onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (chatBlocked()) { showToast("Host", "Chat is turned off for you."); return; }
      if (!file || !file.type.startsWith("image/")) return;
      if (file.size > 2 * 1024 * 1024) { showToast("Picture", "That picture is over 2 MB. Try a smaller one."); return; }
      const reader = new FileReader();
      reader.onload = () => ws.send(JSON.stringify({ type: "chat", text: "", image: reader.result }));
      reader.readAsDataURL(file);
    };
    document.addEventListener("click", () => {
      document.querySelectorAll(".miniPicker").forEach((p) => { p.style.display = "none"; });
    });
    document.getElementById("leave").onclick = leaveCall;
    document.getElementById("chatClose").onclick = () => {
      if (chatOnlyMode) { leaveCall(); return; }
      chatPanel.style.display = "none";
    };
    document.getElementById("hostClose").onclick = () => { hostPanel.style.display = "none"; };
    window.addEventListener("beforeunload", () => { if (ws) ws.close(); });

    (function watchRooms() {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const peek = new WebSocket(proto + "://" + location.host);
      peek.onopen = () => { peek.send(JSON.stringify({ type: "watchrooms" })); checkModName(); };
      peek.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === "rooms") showRoomList(m.rooms);
        if (m.type === "modcheck") { nameIsModded = !!m.modded; updateModBox(); }
      };
      window.__peek = peek;
    })();
  </script>
</body>
</html>`;
const app = express();
app.get("/", (req, res) => res.type("html").send(PAGE));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 4 * 1024 * 1024 });

const HUNTER_CODE = "120113";
const VALID_ROOMS = ["room1", "room2", "room3"];
const ALLOWED_EMOJIS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F389}", "\u{1F62E}", "\u{1F44F}", "\u{1F525}", "\u{1F384}"];
const MAX_HISTORY = 40;

// ---- saved data (survives restarts as long as your host keeps files) ----
// mods: [{ name, code, tokens: [] }]  code is empty until that person sets it on their first join
// sounds: names of people Hunter let use the soundboard
const DATA_FILE = "data.json";
let saved = { room3Code: "1201", banned: [], banLog: [], hunterTokens: [], mods: [], sounds: [] };
try { saved = Object.assign(saved, JSON.parse(fs.readFileSync(DATA_FILE, "utf8"))); } catch (e) {}
if (!Array.isArray(saved.mods)) saved.mods = [];
if (!Array.isArray(saved.sounds)) saved.sounds = [];
function hasSound(name) {
  const n = String(name || "").trim().toLowerCase();
  return saved.sounds.some((s) => s.toLowerCase() === n);
}
const CHAT_LOG = { room1: [], room2: [], room3: [] };
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SOUND_IDS = ["airhorn", "applause", "trombone", "drumroll", "bell", "laugh"];
function saveData() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(saved)); } catch (e) { console.log("Could not save data.json"); }
}
function findMod(name) {
  const n = String(name || "").trim().toLowerCase();
  return saved.mods.find((m) => m.name.toLowerCase() === n) || null;
}

const rooms = {};
const history = { room1: [], room2: [], room3: [] };
const typers = { room1: new Map(), room2: new Map(), room3: new Map() };
const newLocks = () => ({ mute: false, cam: false, share: false, chat: false });
const roomLocks = { room1: newLocks(), room2: newLocks(), room3: newLocks() };
const roomStart = { room1: null, room2: null, room3: null };
const polls = { room1: null, room2: null, room3: null };
const watchers = new Set();
let nextId = 1;
let nextMsgId = 1;

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function roomMembers(room) {
  return rooms[room] ? [...rooms[room].values()] : [];
}

function roomSummary() {
  const out = {};
  VALID_ROOMS.forEach((r) => {
    out[r] = roomMembers(r).filter((p) => !p.chatOnly).map((p) => p.name);
  });
  return out;
}

function broadcastRooms() {
  const summary = roomSummary();
  watchers.forEach((w) => send(w, { type: "rooms", rooms: summary }));
}

function broadcastTyping(room) {
  roomMembers(room).forEach((p) => {
    const others = [...typers[room].entries()].filter(([id]) => id !== p.id).map(([, n]) => n);
    send(p, { type: "typing", names: others });
  });
}

function pollFor(room, ws) {
  const p = polls[room];
  if (!p) return null;
  const counts = p.options.map(() => 0);
  p.votes.forEach((opt) => { counts[opt]++; });
  return { question: p.question, options: p.options, counts, myVote: p.votes.has(ws.id) ? p.votes.get(ws.id) : null };
}
function broadcastPoll(room) {
  roomMembers(room).forEach((p) => send(p, { type: "poll", poll: pollFor(room, p) }));
}

// only the full host (Hunter) sees the ban lists
function sendBansToHosts(room) {
  roomMembers(room).filter((p) => p.isFullHost).forEach((h) => {
    send(h, { type: "bans", banned: saved.banned, log: saved.banLog.slice(-30) });
  });
}

function removeFromRoom(ws) {
  watchers.delete(ws);
  if (ws.room && rooms[ws.room] && rooms[ws.room].has(ws.id)) {
    const room = ws.room;
    rooms[room].delete(ws.id);
    typers[room].delete(ws.id);
    if (polls[room]) { polls[room].votes.delete(ws.id); broadcastPoll(room); }
    for (const p of rooms[room].values()) {
      if (!ws.chatOnly) send(p, { type: "left", id: ws.id });
    }
    if (ws.isHost && !roomMembers(room).some((p) => p.isHost)) {
      roomLocks[room] = newLocks();
      for (const p of roomMembers(room)) send(p, { type: "locks", locks: roomLocks[room] });
    }
    // when the room empties, the meeting is over: reset the timer and the poll
    if (roomMembers(room).length === 0) { roomStart[room] = null; polls[room] = null; }
    broadcastTyping(room);
    broadcastRooms();
  }
}
wss.on("connection", (ws) => {
  ws.color = "";
  ws.canSound = false;
  ws.id = String(nextId++);
  ws.room = null;
  ws.chatOnly = false;
  ws.isHost = false;
  ws.isFullHost = false;
  ws.deviceId = "";
  ws.camOff = true;
  ws.micOff = true;
  ws.forced = { mute: false, cam: false, share: false, chat: false };
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === "watchrooms") {
      watchers.add(ws);
      send(ws, { type: "rooms", rooms: roomSummary() });
      return;
    }

    // the join screen asks whether a typed name is modded, so it can show the code box
    if (msg.type === "checkmod") {
      send(ws, { type: "modcheck", modded: !!findMod(String(msg.name || "").slice(0, 30)) });
      return;
    }

    if (msg.type === "join") {
      if (ws.room) return;
      if (!VALID_ROOMS.includes(msg.room)) return;
      const deviceId = String(msg.deviceId || "").slice(0, 80);
      if (deviceId && saved.banned.some((b) => b.deviceId === deviceId)) {
        send(ws, { type: "error", message: "You have been banned from Friends Call." });
        return;
      }
      if (msg.room === "room3" && msg.code !== saved.room3Code) {
        send(ws, { type: "error", message: "Wrong code for Room 3." });
        return;
      }
      const joinName = String(msg.name || "Guest").slice(0, 30);
      let newToken = null;
      let newModToken = null;
      let isFullHost = false;
      let isMod = false;

      if (joinName.trim() === "Hunter") {
        const tokenOk = typeof msg.hunterToken === "string" && msg.hunterToken && saved.hunterTokens.includes(msg.hunterToken);
        const codeOk = msg.hunterCode === HUNTER_CODE;
        if (!tokenOk && !codeOk) {
          send(ws, { type: "error", message: "Wrong code for the name Hunter.", clearToken: !!msg.hunterToken });
          return;
        }
        if (codeOk && !tokenOk) {
          newToken = crypto.randomBytes(24).toString("hex");
          saved.hunterTokens.push(newToken);
          if (saved.hunterTokens.length > 20) saved.hunterTokens.shift();
          saveData();
        }
        isFullHost = true;
      } else {
        // a modded name is locked: the person sets their own code the first time, then needs it (or a saved token) every time
        const mod = findMod(joinName);
        if (mod) {
          const tokenOk = typeof msg.modToken === "string" && msg.modToken && mod.tokens.includes(msg.modToken);
          const typed = String(msg.modCode || "").trim().slice(0, 40);
          if (!mod.code) {
            if (!typed) {
              send(ws, { type: "error", message: "You were made a mod. Type the code you want to use for this name, then join again.", needModCode: true });
              return;
            }
            mod.code = typed;
            newModToken = crypto.randomBytes(24).toString("hex");
            mod.tokens.push(newModToken);
            saveData();
          } else if (!tokenOk) {
            if (!typed || typed !== mod.code) {
              send(ws, { type: "error", message: typed ? "Wrong code for this name." : "This name needs its code.", needModCode: true, clearModToken: !!msg.modToken });
              return;
            }
            newModToken = crypto.randomBytes(24).toString("hex");
            mod.tokens.push(newModToken);
            if (mod.tokens.length > 10) mod.tokens.shift();
            saveData();
          }
          isMod = true;
        }
      }

      ws.room = msg.room;
      ws.chatOnly = !!msg.chatOnly;
      ws.name = joinName;
      ws.deviceId = deviceId;
      ws.isFullHost = isFullHost;
      ws.isHost = isFullHost || isMod;
      ws.color = COLOR_RE.test(String(msg.color || "")) ? String(msg.color) : "";
      ws.canSound = isFullHost || hasSound(joinName);
      rooms[ws.room] = rooms[ws.room] || new Map();
      const room = rooms[ws.room];
      if (!roomStart[ws.room]) roomStart[ws.room] = Date.now();

      const others = ws.chatOnly ? [] : [...room.values()].filter((p) => !p.chatOnly).map((p) => ({ id: p.id, name: p.name, camOff: p.camOff, micOff: p.micOff }));
      send(ws, { type: "joined", id: ws.id, peers: others, history: history[ws.room], host: ws.isHost, fullHost: ws.isFullHost, locks: roomLocks[ws.room], startedAt: roomStart[ws.room], poll: pollFor(ws.room, ws) });
      send(ws, { type: "soundperm", on: ws.canSound });
      room.set(ws.id, ws);
      if (newToken) send(ws, { type: "hunterToken", token: newToken });
      if (newModToken) send(ws, { type: "modToken", token: newModToken });
      if (ws.isFullHost) sendBansToHosts(ws.room);

      if (!ws.chatOnly) {
        for (const p of room.values()) {
          if (p.id !== ws.id) send(p, { type: "peerjoined", id: ws.id, name: ws.name });
        }
      }
      broadcastRooms();
    }
    
    if (msg.type === "chat" && ws.room) {
      if (!ws.isHost && (ws.forced.chat || roomLocks[ws.room].chat)) return;
      const text = String(msg.text || "").trim().slice(0, 500);
      let image = null;
      if (typeof msg.image === "string" && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+\/=]+$/.test(msg.image) && msg.image.length < 3 * 1024 * 1024) image = msg.image;
      if (!text && !image) return;
      const entry = { type: "chat", msgId: nextMsgId++, name: ws.name, color: ws.color, text, image, reacts: [] };
      CHAT_LOG[ws.room].push({ at: Date.now(), name: ws.name, text: text || "[picture]" });
      if (CHAT_LOG[ws.room].length > 500) CHAT_LOG[ws.room].shift();
      history[ws.room].push(entry);
      if (history[ws.room].length > MAX_HISTORY) history[ws.room].shift();
      typers[ws.room].delete(ws.id);
      for (const p of roomMembers(ws.room)) send(p, { ...entry, fromId: ws.id });
      broadcastTyping(ws.room);
    }

    // change your name color
    if (msg.type === "setcolor" && ws.room) {
      if (COLOR_RE.test(String(msg.color || ""))) ws.color = String(msg.color);
      else ws.color = "";
    }

    // private message to one person in the same room
    if (msg.type === "whisper" && ws.room) {
      if (!ws.isHost && (ws.forced.chat || roomLocks[ws.room].chat)) return;
      const text = String(msg.text || "").trim().slice(0, 500);
      if (!text) return;
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.to));
      if (!target || target.id === ws.id) return;
      const out = { type: "whisper", fromId: ws.id, from: ws.name, to: target.name, color: ws.color, text };
      send(target, out);
      send(ws, out);
    }

    // chat download: hosts and mods only
    if (msg.type === "downloadchat" && ws.room && ws.isHost) {
      const lines = CHAT_LOG[ws.room].map((m) => "[" + new Date(m.at).toLocaleString("en-US", { timeZone: "America/Denver" }) + "] " + m.name + ": " + m.text);
      send(ws, { type: "chatlog", room: ws.room, text: lines.length ? lines.join("\n") : "No messages yet." });
    }

    // soundboard: only people Hunter switched on
    if (msg.type === "playsound" && ws.room && !ws.chatOnly) {
      if (!ws.canSound) return;
      if (!SOUND_IDS.includes(msg.sound)) return;
      const now = Date.now();
      if (ws.lastSound && now - ws.lastSound < 3000) return;
      ws.lastSound = now;
      for (const p of roomMembers(ws.room)) send(p, { type: "playsound", sound: msg.sound, from: ws.name });
    }

    // Hunter picks who can use the soundboard
    if (msg.type === "hostsoundon" && ws.room && ws.isFullHost) {
      const name = String(msg.name || "").trim().slice(0, 30);
      if (!name) return;
      if (!hasSound(name)) { saved.sounds.push(name); saveData(); }
      VALID_ROOMS.forEach((r) => roomMembers(r).forEach((p) => {
        if (p.name && p.name.toLowerCase() === name.toLowerCase()) { p.canSound = true; send(p, { type: "soundperm", on: true }); }
      }));
      send(ws, { type: "modnotice", text: name + " can use the soundboard now." });
    }

    if (msg.type === "hostsoundoff" && ws.room && ws.isFullHost) {
      const name = String(msg.name || "").trim().toLowerCase();
      const idx = saved.sounds.findIndex((s) => s.toLowerCase() === name);
      if (idx !== -1) saved.sounds.splice(idx, 1);
      saveData();
      VALID_ROOMS.forEach((r) => roomMembers(r).forEach((p) => {
        if (p.name && p.name.toLowerCase() === name && !p.isFullHost) { p.canSound = false; send(p, { type: "soundperm", on: false }); }
      }));
      send(ws, { type: "modnotice", text: String(msg.name || "").trim() + " can't use the soundboard anymore." });
    }

    if (msg.type === "msgreact" && ws.room) {
      if (!ALLOWED_EMOJIS.includes(msg.emoji)) return;
      const entry = history[ws.room].find((m) => m.msgId === msg.msgId);
      if (!entry) return;
      let r = entry.reacts.find((x) => x.emoji === msg.emoji);
      if (!r) { r = { emoji: msg.emoji, count: 0 }; entry.reacts.push(r); }
      r.count++;
      for (const p of roomMembers(ws.room)) send(p, { type: "msgreact", msgId: msg.msgId, emoji: msg.emoji, count: r.count });
    }

    if (msg.type === "typing" && ws.room) {
      if (msg.on && !ws.isHost && (ws.forced.chat || roomLocks[ws.room].chat)) return;
      if (msg.on) typers[ws.room].set(ws.id, ws.name);
      else typers[ws.room].delete(ws.id);
      broadcastTyping(ws.room);
    }

    if (msg.type === "camstate" && ws.room && !ws.chatOnly) {
      ws.camOff = !!msg.off;
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "camstate", id: ws.id, off: !!msg.off });
      }
    }

    // mute icon: everyone is told when you mute or unmute
    if (msg.type === "micstate" && ws.room && !ws.chatOnly) {
      ws.micOff = !!msg.off;
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "micstate", id: ws.id, off: !!msg.off });
      }
    }

    // speaking glow: everyone is told when you start or stop talking
    if (msg.type === "speaking" && ws.room && !ws.chatOnly) {
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "speaking", id: ws.id, on: !!msg.on });
      }
    }

    if (msg.type === "react" && ws.room && !ws.chatOnly) {
      if (!ALLOWED_EMOJIS.includes(msg.emoji)) return;
      for (const p of roomMembers(ws.room)) send(p, { type: "react", emoji: msg.emoji, fromId: ws.id });
    }

    if (msg.type === "pollvote" && ws.room && polls[ws.room]) {
      const p = polls[ws.room];
      const opt = Number(msg.option);
      if (!Number.isInteger(opt) || opt < 0 || opt >= p.options.length) return;
      p.votes.set(ws.id, opt);
      broadcastPoll(ws.room);
    }

    // ---- host powers: Hunter (full host) and mods ----
    if (msg.type === "hostkick" && ws.room && ws.isHost) {
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.target));
      if (target && target.id !== ws.id && !target.isFullHost) {
        send(target, { type: "kicked" });
        setTimeout(() => { removeFromRoom(target); target.terminate(); }, 300);
      }
    }

    // ban, unban and the Room 3 password are for Hunter only
    if (msg.type === "hostban" && ws.room && ws.isFullHost) {
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.target));
      if (target && target.id !== ws.id) {
        if (target.deviceId && !saved.banned.some((b) => b.deviceId === target.deviceId)) {
          saved.banned.push({ deviceId: target.deviceId, name: target.name });
        }
        saved.banLog.push({ action: "Banned", name: target.name, at: Date.now() });
        if (saved.banLog.length > 100) saved.banLog.shift();
        saveData();
        send(target, { type: "banned" });
        setTimeout(() => { removeFromRoom(target); target.terminate(); }, 300);
        VALID_ROOMS.forEach(sendBansToHosts);
      }
    }

    if (msg.type === "hostunban" && ws.room && ws.isFullHost) {
      const idx = saved.banned.findIndex((b) => b.deviceId === msg.deviceId);
      if (idx !== -1) {
        const gone = saved.banned.splice(idx, 1)[0];
        saved.banLog.push({ action: "Unbanned", name: gone.name, at: Date.now() });
        if (saved.banLog.length > 100) saved.banLog.shift();
        saveData();
        VALID_ROOMS.forEach(sendBansToHosts);
      }
    }

    if (msg.type === "hostroomcode" && ws.room && ws.isFullHost) {
      const code = String(msg.code || "").trim().slice(0, 30);
      if (!code) return;
      saved.room3Code = code;
      saveData();
    }

    // modding and unmodding are for Hunter only
    if (msg.type === "hostmod" && ws.room && ws.isFullHost) {
      const name = String(msg.name || "").trim().slice(0, 30);
      if (!name || name.toLowerCase() === "hunter") return;
      if (!findMod(name)) {
        saved.mods.push({ name, code: "", tokens: [] });
        saveData();
      }
      send(ws, { type: "modnotice", text: name + " is now a mod. They will set their own code the next time they join." });
    }

    if (msg.type === "hostunmod" && ws.room && ws.isFullHost) {
      const name = String(msg.name || "").trim().toLowerCase();
      const idx = saved.mods.findIndex((m) => m.name.toLowerCase() === name);
      if (idx !== -1) {
        const gone = saved.mods.splice(idx, 1)[0];
        saveData();
        // anyone in a room under that name loses host powers on their next join; kick them out now so it takes effect
        VALID_ROOMS.forEach((r) => roomMembers(r).forEach((p) => {
          if (p.name && p.name.toLowerCase() === gone.name.toLowerCase() && !p.isFullHost) {
            send(p, { type: "kicked" });
            setTimeout(() => { removeFromRoom(p); p.terminate(); }, 300);
          }
        }));
        send(ws, { type: "modnotice", text: gone.name + " is no longer a mod." });
      } else {
        send(ws, { type: "modnotice", text: "No mod with that name." });
      }
    }

    if (msg.type === "hostforce" && ws.room && ws.isHost) {
      if (!["mute", "cam", "share", "chat"].includes(msg.action)) return;
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.target));
      if (target && target.id !== ws.id && !target.isFullHost) {
        target.forced[msg.action] = !!msg.on;
        send(target, { type: "force", action: msg.action, on: !!msg.on });
      }
    }

    if (msg.type === "hostlock" && ws.room && ws.isHost) {
      if (!["mute", "cam", "share", "chat"].includes(msg.key)) return;
      roomLocks[ws.room][msg.key] = !!msg.on;
      for (const p of roomMembers(ws.room)) send(p, { type: "locks", locks: roomLocks[ws.room] });
    }

    if (msg.type === "hostsanta" && ws.room && ws.isHost) {
      const pool = roomMembers(ws.room).filter((p) => !p.chatOnly);
      if (!pool.length) return;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      for (const p of roomMembers(ws.room)) send(p, { type: "santa", name: pick.name });
    }

    if (msg.type === "hostannounce" && ws.room && ws.isHost) {
      const text = String(msg.text || "").trim().slice(0, 200);
      if (!text) return;
      for (const p of roomMembers(ws.room)) send(p, { type: "announce", text });
    }

    if (msg.type === "hostpoll" && ws.room && ws.isHost) {
      const question = String(msg.question || "").trim().slice(0, 120);
      const options = Array.isArray(msg.options) ? msg.options.map((o) => String(o).trim().slice(0, 40)).filter(Boolean).slice(0, 6) : [];
      if (!question || options.length < 2) return;
      polls[ws.room] = { question, options, votes: new Map() };
      broadcastPoll(ws.room);
    }

    if (msg.type === "hostpollclose" && ws.room && ws.isHost) {
      polls[ws.room] = null;
      broadcastPoll(ws.room);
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
