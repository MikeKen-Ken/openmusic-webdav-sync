// ==UserScript==
// @name         OpenMusic - WebDAV favourite sync
// @namespace    https://qqovo.top/
// @version      1.3.0
// @description  Two-way favourite sync for qqovo.top via private WebDAV. No Tampermonkey menu — use the ♡ Sync button. Incomplete listings never delete songs.
// @match        https://qqovo.top/*
// @run-at       document-idle
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.notification
// @grant        GM.xmlHttpRequest
// @connect      *
// @noframes
// @require      https://cdn.socket.io/4.8.1/socket.io.min.js
// ==/UserScript==
