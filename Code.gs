/**
 * Champions Arena — bookings sync (Google Apps Script)
 *
 * This script runs in ABDUL's Google account and stores ONLY bookings
 * plus the staff name list in two small JSON files in his Drive
 * ("champions-arena-bookings.json" and "champions-arena-staff.json").
 * It has no access to the Turf Ledger money data — that stays in the
 * ledger app's private Drive app-data, which staff never sign into.
 *
 * Staff names are dynamic: the Turf Ledger (owner role) sends the
 * current staff names from its Staff Register with every sync; this
 * script stores them and returns them to the staff app, so a new
 * staff member added in the ledger appears in the staff app login
 * after the next sync. Staff-role requests can never change the list.
 *
 * REDEPLOY NEEDED for dynamic staff names, cancel tie-break and
 * cancelled/rescheduled/edited-by actor fields + staff notes/tasks (version 8: overlap reject + exact-duplicate dedupe): paste this whole file over
 * Code.gs in the Apps Script project, keep SYNC_KEY below as the key
 * already in use, then Deploy → Manage deployments → edit (pencil) →
 * Version: New version → Deploy. The Web app URL stays the same.
 * Until redeployed, the old script ignores staffNames: bookings still
 * sync, but new staff do not appear and their bookings are recorded
 * as booked by "Abdul".
 *
 * Setup: see SETUP.md in this folder.
 */

// Keep this as the SAME key already used in:
//   - Turf Ledger → Settings → Staff booking sync
// Staff phones never send this key: staff sync uses their approved
// login session token only. Changing it here requires updating the
// owner ledger setting to match.
var SYNC_KEY = "champions-arena-2026";

var FILE_NAME = "champions-arena-bookings.json";
var STAFF_FILE_NAME = "champions-arena-staff.json";
var NOTES_FILE_NAME = "champions-arena-notes.json";
var USERS_FILE_NAME = "champions-arena-users.json";
var SESSION_MS = 30*24*60*60*1000;
var DEFAULT_STAFF = ["Akmal", "Jalal", "Jezeel", "Ziya"];

function doGet() {
  return jsonOut({ ok: true, service: "champions-arena-bookings", version: 8 });
}

function tokenFrom(body) {
  body = body || {};
  return String(body.token || body.authToken || body.sessionToken || "");
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    var action = String(body.action || "");
    if (action === "signup") return handleSignup(body);
    if (action === "login") return handleLogin(body);
    if (action === "logout") return handleLogout(body);
    if (action === "changePassword") return handleChangePassword(body);
    if (action === "ownerAuth") return handleOwnerAuth(body);
    if (action !== "sync") return jsonOut({ ok: false, error: "Unknown action" });

    var staffToken = tokenFrom(body);
    var role = (body.role === "staff" || (staffToken && body.role !== "owner")) ? "staff" : "owner";
    var actor = "Akmal";
    if (role === "owner") {
      if (!SYNC_KEY || body.key !== SYNC_KEY) return jsonOut({ ok: false, code: "AUTH", error: "Owner sync key required" });
      applyOwnerStaffLinks(body.staffAuthLinks);
    } else {
      var auth = authenticateToken(staffToken);
      if (!auth.ok) return jsonOut({ ok: false, code: "AUTH", error: auth.error });
      actor = auth.user.linkedStaffName || auth.user.name || auth.user.username;
      if (auth.user.mustChangePassword) return jsonOut({ ok: false, code: "MUST_CHANGE_PASSWORD", error: "Set a new password first" });
    }

    var staffNames = readStaffNames();
    if (role === "owner" && Array.isArray(body.staffNames)) {
      var incoming = cleanStaffNames(body.staffNames);
      if (incoming.length) {
        staffNames = incoming;
        writeStaffNames(staffNames, Number(body.staffUpdatedAt) || Date.now());
      }
    }

    var stored = dedupeExactBookings(readBookings().map(cleanBooking).filter(function (b) { return b && b.customer; }));
    var map = {};
    stored.forEach(function (b) { map[b.id] = b; });
    var rejectedBookings = [];

    var incoming = (Array.isArray(body.bookings) ? body.bookings : []).map(cleanBooking).filter(function (b) { return b && b.customer; });
    /* Free slots first (cancel/delete/move existing), then new bookings,
       so a reschedule + refill in one sync is not falsely rejected. */
    incoming.sort(function (a, b) {
      var rank = function (x) { return (x.deleted || x.status === "cancelled") ? 0 : (map[x.id] ? 1 : 2); };
      return rank(a) - rank(b) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });

    incoming.forEach(function (b) {
      var cur = map[b.id];
      if (bookingWins(b, cur)) {
        var introducesSlot = !cur || cur.deleted || cur.status === "cancelled" ||
          cur.date !== b.date || cur.start !== b.start || cur.end !== b.end;
        if (!b.deleted && b.status !== "cancelled" && introducesSlot) {
          var clash = bookingClash(b, map);
          if (clash) {
            rejectedBookings.push({ id: b.id, customer: b.customer, date: b.date, start: b.start, end: b.end,
              conflictId: clash.id, conflictCustomer: clash.customer, conflictStart: clash.start, conflictEnd: clash.end,
              reason: exactBookingKey(b) && exactBookingKey(b) === exactBookingKey(clash) ? "duplicate" : "overlap" });
            return; /* keep previous stored version, or omit new booking; never cancel the existing one */
          }
        }
        if (cur && cur.createdAt && (!b.createdAt || cur.createdAt < b.createdAt)) b.createdAt = cur.createdAt;
        if (role === "staff") {
          b.advance = cur ? (cur.advance || 0) : 0;
          b.bookedBy = cur ? cur.bookedBy : actor;
          if (!cur || JSON.stringify(stripBookingActor(b)) !== JSON.stringify(stripBookingActor(cur))) {
            if (b.lastAction) { b.lastActionBy = actor; }
            if (b.status === "cancelled" && (!cur || cur.status !== "cancelled")) b.cancelledBy = actor;
            if (b.rescheduledBy && (!cur || b.rescheduledAt !== cur.rescheduledAt)) b.rescheduledBy = actor;
            if (b.editedBy && (!cur || b.editedAt !== cur.editedAt)) b.editedBy = actor;
            if (b.restoredBy && (!cur || b.restoredAt !== cur.restoredAt)) b.restoredBy = actor;
          }
        }
        map[b.id] = b;
      }
    });

    var merged = dedupeExactBookings(Object.keys(map).map(function (k) { return map[k]; }));
    writeBookings(merged);

    var noteMap = {};
    readNotes().forEach(function (n) { noteMap[n.id] = n; });
    (Array.isArray(body.notes) ? body.notes : []).forEach(function (raw) {
      var n = cleanNote(raw);
      if (!n || !n.text) return;
      var curN = noteMap[n.id];
      if (noteWins(n, curN)) {
        if (curN && curN.createdAt && curN.createdAt < n.createdAt) n.createdAt = curN.createdAt;
        if (role === "staff") {
          n.addedBy = curN ? curN.addedBy : actor;
          if (n.done && (!curN || !curN.done)) n.doneBy = actor;
          if (!n.done) n.doneBy = "";
        }
        noteMap[n.id] = n;
      }
    });
    var mergedNotes = Object.keys(noteMap).map(function (k) { return noteMap[k]; });
    writeNotes(mergedNotes);

    var out = merged.map(function (b) {
      if (role !== "staff") return b;
      var copy = {};
      Object.keys(b).forEach(function (k) { if (k !== "advance") copy[k] = b[k]; });
      return copy;
    });
    var resp = { ok: true, bookings: out, rejectedBookings: rejectedBookings, notes: mergedNotes, staffNames: staffNames, serverTime: Date.now() };
    if (role === "owner") resp.authUsers = publicUsers(readUsers().users);
    return jsonOut(resp);
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function stripBookingActor(b) {
  var c = {}; Object.keys(b).forEach(function(k){ if (["lastActionBy","cancelledBy","rescheduledBy","editedBy","restoredBy","advance","bookedBy"].indexOf(k)<0) c[k]=b[k]; }); return c;
}

/* ---------- staff auth: signup / approval / sessions ----------
   Passwords are never stored or returned in plaintext: each user has a
   random salt and an iterated SHA-256 hash. Session tokens are returned
   once to the staff phone; only their SHA-256 hash is stored here. */
function cleanUsername(v){ return String(v||"").trim().toLowerCase().replace(/\s+/g,"").slice(0,40); }
function validUsername(u){ return /^[a-z0-9][a-z0-9._-]{2,39}$/.test(u); }
function cleanEmail(v){ return String(v||"").trim().toLowerCase().slice(0,120); }
function validEmail(e){ return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }
function validPassword(p){ return typeof p==="string" && p.length>=8 && p.length<=128; }
function bytesToHex(bytes){ return bytes.map(function(b){ return ("0"+((b+256)%256).toString(16)).slice(-2); }).join(""); }
function sha256Hex(text){
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return bytesToHex(bytes);
}
function hashPassword(salt,password){
  var h = sha256Hex(salt+"|"+password);
  for (var i=0;i<5000;i++) h = sha256Hex(h+"|"+salt);
  return h;
}
function randomToken(){ return Utilities.getUuid()+"."+Utilities.getUuid()+"."+Utilities.getUuid(); }
function readUsers(){
  var data = readJsonFile(USERS_FILE_NAME, null);
  if (!data || typeof data!=="object") data = {};
  if (!Array.isArray(data.users)) data.users=[];
  if (!Array.isArray(data.sessions)) data.sessions=[];
  var now=Date.now();
  data.sessions=data.sessions.filter(function(s){ return s && s.tokenHash && Number(s.expiresAt)>now; });
  return data;
}
function writeUsers(data){ writeJsonFile(USERS_FILE_NAME, data); }
function publicUser(u){
  return { username:u.username, email:u.email, name:u.name, status:u.status,
    linkedStaffName:u.linkedStaffName||"", createdAt:u.createdAt||0,
    approvedAt:u.approvedAt||0, lastLoginAt:u.lastLoginAt||0,
    mustChangePassword:!!u.mustChangePassword };
}
function publicUsers(users){ return (users||[]).map(publicUser); }
function findUser(data,username){
  username=cleanUsername(username);
  for (var i=0;i<data.users.length;i++) if (data.users[i].username===username) return data.users[i];
  return null;
}
function revokeSessions(data,username){
  data.sessions=data.sessions.filter(function(s){ return s.username!==username; });
}
function handleSignup(body){
  var name=String(body.name||"").trim().replace(/\s+/g," ").slice(0,60);
  var email=cleanEmail(body.email), username=cleanUsername(body.username), password=String(body.password||"");
  if (!name) return jsonOut({ok:false,error:"Enter your name"});
  if (!validEmail(email)) return jsonOut({ok:false,error:"Enter a valid email"});
  if (!validUsername(username)) return jsonOut({ok:false,error:"Username: 3-40 letters, numbers, dot, dash or underscore"});
  if (!validPassword(password)) return jsonOut({ok:false,error:"Password must be at least 8 characters"});
  var data=readUsers();
  if (findUser(data,username)) return jsonOut({ok:false,error:"Username already taken"});
  if (data.users.some(function(u){return u.email===email;})) return jsonOut({ok:false,error:"Email already registered"});
  var salt=Utilities.getUuid()+Utilities.getUuid();
  var user={ id:Utilities.getUuid(), name:name, email:email, username:username,
    salt:salt, passwordHash:hashPassword(salt,password), status:"pending",
    linkedStaffName:"", createdAt:Date.now(), approvedAt:0, lastLoginAt:0, mustChangePassword:false };
  data.users.push(user); writeUsers(data);
  return jsonOut({ok:true,status:"pending",user:publicUser(user),message:"Signup sent. Akmal must approve it in the ledger."});
}
function handleLogin(body){
  var username=cleanUsername(body.username), password=String(body.password||"");
  var data=readUsers(), user=findUser(data,username);
  if (!user || !validPassword(password) || hashPassword(user.salt,password)!==user.passwordHash)
    return jsonOut({ok:false,code:"AUTH",error:"Wrong username or password"});
  if (user.status!=="approved")
    return jsonOut({ok:false,code:"NOT_APPROVED",status:user.status,error:user.status==="pending"?"Waiting for Akmal approval":(user.status==="disabled"?"Account disabled by Akmal":"Signup rejected by Akmal")});
  var token=randomToken(), now=Date.now();
  data.sessions.push({tokenHash:sha256Hex(token),username:username,createdAt:now,expiresAt:now+SESSION_MS});
  user.lastLoginAt=now; writeUsers(data);
  return jsonOut({ok:true,token:token,expiresAt:now+SESSION_MS,user:publicUser(user)});
}
function authenticateToken(token){
  token=String(token||"");
  if (!token) return {ok:false,error:"Login required"};
  var data=readUsers(), hash=sha256Hex(token), now=Date.now(), sess=null;
  data.sessions.forEach(function(s){ if(s.tokenHash===hash) sess=s; });
  if (!sess || Number(sess.expiresAt)<=now) return {ok:false,error:"Session expired — login again"};
  var user=findUser(data,sess.username);
  if (!user || user.status!=="approved") return {ok:false,error:"Account not approved"};
  return {ok:true,user:user,session:sess};
}
function handleLogout(body){
  var token=tokenFrom(body), data=readUsers(), hash=sha256Hex(token);
  data.sessions=data.sessions.filter(function(s){return s.tokenHash!==hash;});
  writeUsers(data);
  return jsonOut({ok:true});
}
function handleChangePassword(body){
  var auth=authenticateToken(tokenFrom(body));
  if (!auth.ok) return jsonOut({ok:false,code:"AUTH",error:auth.error});
  var current=String(body.currentPassword||""), next=String(body.newPassword||"");
  if (!validPassword(next)) return jsonOut({ok:false,error:"New password must be at least 8 characters"});
  var data=readUsers(), user=findUser(data,auth.user.username);
  if (!user || hashPassword(user.salt,current)!==user.passwordHash)
    return jsonOut({ok:false,code:"AUTH",error:"Current password is wrong"});
  user.salt=Utilities.getUuid()+Utilities.getUuid();
  user.passwordHash=hashPassword(user.salt,next);
  user.mustChangePassword=false;
  revokeSessions(data,user.username);
  var token=randomToken(), now=Date.now();
  data.sessions.push({tokenHash:sha256Hex(token),username:user.username,createdAt:now,expiresAt:now+SESSION_MS});
  writeUsers(data);
  return jsonOut({ok:true,token:token,expiresAt:now+SESSION_MS,user:publicUser(user)});
}
function applyOwnerStaffLinks(links){
  if (!Array.isArray(links)) return;
  var data=readUsers(), changed=false;
  links.forEach(function(l){
    if (!l) return;
    var user=findUser(data,l.username);
    var staffName=cleanActor(l.staffName);
    if (user && staffName && user.linkedStaffName!==staffName){ user.linkedStaffName=staffName; changed=true; }
  });
  if (changed) writeUsers(data);
}
function handleOwnerAuth(body){
  if (!SYNC_KEY || body.key!==SYNC_KEY) return jsonOut({ok:false,code:"AUTH",error:"Owner key required"});
  var op=String(body.op||""), username=cleanUsername(body.username);
  var data=readUsers(), user=findUser(data,username);
  if (!user) return jsonOut({ok:false,error:"User not found: "+username});
  if (op==="approve"){
    var staffName=cleanActor(body.staffName)||user.linkedStaffName||user.name;
    user.status="approved"; user.linkedStaffName=staffName; user.approvedAt=Date.now();
  } else if (op==="reject"){
    user.status="rejected"; revokeSessions(data,username);
  } else if (op==="disable"){
    user.status="disabled"; revokeSessions(data,username);
  } else if (op==="enable"){
    user.status="approved"; user.approvedAt=user.approvedAt||Date.now();
  } else if (op==="link"){
    var linkName=cleanActor(body.staffName);
    if (!linkName) return jsonOut({ok:false,error:"Staff name required"});
    user.linkedStaffName=linkName;
  } else if (op==="resetPassword"){
    var pw=String(body.password||"");
    if (!validPassword(pw)) return jsonOut({ok:false,error:"Temporary password must be at least 8 characters"});
    user.salt=Utilities.getUuid()+Utilities.getUuid();
    user.passwordHash=hashPassword(user.salt,pw);
    user.mustChangePassword=true;
    revokeSessions(data,username);
  } else return jsonOut({ok:false,error:"Unknown owner auth operation"});
  writeUsers(data);
  return jsonOut({ok:true,user:publicUser(user),authUsers:publicUsers(data.users)});
}

function exactBookingKey(b) {
  if (!b || b.deleted || b.status === "cancelled") return "";
  var phone = String(b.phone || "").replace(/\D/g, "");
  if (phone.length === 12 && phone.slice(0, 2) === "91") phone = phone.slice(2);
  if (phone.length === 11 && phone.charAt(0) === "0") phone = phone.slice(1);
  return [String(b.customer || "").trim().replace(/\s+/g, " ").toLowerCase(), phone, b.date, b.start, b.end, String(b.sport || "").toLowerCase()].join("|");
}
function dedupeExactBookings(list) {
  var seen = {}, out = [];
  (Array.isArray(list) ? list : []).slice().sort(function (a, b) {
    return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0);
  }).forEach(function (b) {
    var k = exactBookingKey(b);
    if (k && seen[k]) return; /* exact confirmed duplicate: earliest wins */
    if (k) seen[k] = 1;
    out.push(b);
  });
  return out;
}
function bookingAbs(b) {
  var p = String(b.date).split("-");
  var base = Date.UTC(+p[0], +p[1] - 1, +p[2]) / 60000;
  var s = base + mins(b.start), e = base + mins(b.end);
  if (e <= s) e += 1440;
  return [s, e];
}
function bookingClash(candidate, map) {
  var c = bookingAbs(candidate), ids = Object.keys(map);
  for (var i = 0; i < ids.length; i++) {
    var b = map[ids[i]];
    if (!b || b.id === candidate.id || b.deleted || b.status === "cancelled") continue;
    var o = bookingAbs(b);
    if (c[0] < o[1] && o[0] < c[1]) return b;
  }
  return null;
}
function bookingWins(b, cur) {
  if (!cur) return true;
  if (b.updatedAt !== cur.updatedAt) return b.updatedAt > cur.updatedAt;
  // Same timestamp: delete beats cancel beats confirmed, so a
  // cancel/delete is never lost to an equal-time confirmed copy.
  var rank = function (x) { return x.deleted ? 2 : (x.status === "cancelled" ? 1 : 0); };
  return rank(b) > rank(cur);
}

function cleanStaffNames(list) {
  if (!Array.isArray(list)) return [];
  var seen = {}, out = [];
  list.forEach(function (x) {
    var name = String((x && typeof x === "object") ? (x.name || "") : x || "")
      .trim().replace(/\s+/g, " ").slice(0, 40);
    var k = name.toLowerCase();
    if (!name || k === "abdul" || seen[k]) return;
    seen[k] = 1;
    out.push(name);
  });
  if (!seen["akmal"]) out.unshift("Akmal"); /* Akmal staff login (official number) */
  return out.slice(0, 50);
}

function cleanBooking(x) {
  if (!x || typeof x !== "object") return null;
  var start = /^\d{2}:\d{2}$/.test(x.start || "") ? x.start : "19:00";
  var end = /^\d{2}:\d{2}$/.test(x.end || "") ? x.end : "20:00";
  var bookedBy = String(x.bookedBy || "").trim().replace(/\s+/g, " ").slice(0, 40);
  var b = {
    id: String(x.id || Utilities.getUuid()),
    date: /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") ? x.date : Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd"),
    customer: String(x.customer || "").trim().slice(0, 80),
    phone: String(x.phone || "").trim().slice(0, 20),
    sport: x.sport === "Cricket" ? "Cricket" : "Football",
    start: start,
    end: end,
    advance: Math.max(0, Math.round((Number(x.advance) || 0) * 100) / 100),
    // Any staff name is kept as-is (dynamic staff list); empty means Abdul.
    bookedBy: bookedBy || "Abdul",
    status: x.status === "cancelled" ? "cancelled" : "confirmed",
    deleted: !!x.deleted,
    lastAction: (["cancelled","rescheduled","edited","restored"].indexOf(x.lastAction) >= 0) ? x.lastAction : "",
    lastActionBy: cleanActor(x.lastActionBy), lastActionAt: Number(x.lastActionAt) || 0,
    cancelledBy: cleanActor(x.cancelledBy), cancelledAt: Number(x.cancelledAt) || 0,
    rescheduledBy: cleanActor(x.rescheduledBy), rescheduledAt: Number(x.rescheduledAt) || 0,
    prevDate: /^\d{4}-\d{2}-\d{2}$/.test(x.prevDate || "") ? x.prevDate : "",
    prevStart: /^\d{2}:\d{2}$/.test(x.prevStart || "") ? x.prevStart : "",
    prevEnd: /^\d{2}:\d{2}$/.test(x.prevEnd || "") ? x.prevEnd : "",
    editedBy: cleanActor(x.editedBy), editedAt: Number(x.editedAt) || 0,
    restoredBy: cleanActor(x.restoredBy), restoredAt: Number(x.restoredAt) || 0,
    createdAt: Number(x.createdAt) || Date.now(),
    updatedAt: Number(x.updatedAt) || Number(x.createdAt) || Date.now()
  };
  var d = mins(b.end) - mins(b.start);
  if (d <= 0) d += 1440;
  b.hours = Math.round(d / 60 * 100) / 100;
  return b;
}


function noteWins(n, cur) {
  if (!cur) return true;
  if (n.updatedAt !== cur.updatedAt) return n.updatedAt > cur.updatedAt;
  if (!!n.done !== !!cur.done) return !!n.done;
  return !!n.deleted && !cur.deleted;
}

function cleanNote(x) {
  if (!x || typeof x !== "object") return null;
  var created = Number(x.createdAt) || Date.now();
  return {
    id: String(x.id || Utilities.getUuid()),
    type: (["Need", "Complaint", "General"].indexOf(x.type) >= 0) ? x.type : "General",
    text: String(x.text || "").trim().slice(0, 500),
    addedBy: cleanActor(x.addedBy) || "Staff",
    createdAt: created,
    updatedAt: Number(x.updatedAt) || created,
    done: !!x.done,
    doneBy: cleanActor(x.doneBy),
    doneAt: Number(x.doneAt) || 0,
    deleted: !!x.deleted
  };
}

function cleanActor(v) {
  return String(v || "").trim().replace(/\s+/g, " ").slice(0, 40);
}

function mins(t) {
  var p = String(t).split(":");
  return (+p[0]) * 60 + (+p[1] || 0);
}

function getFileByName(name) {
  var files = DriveApp.getFilesByName(name);
  return files.hasNext() ? files.next() : null;
}

function readJsonFile(name, fallback) {
  var f = getFileByName(name);
  if (!f) return fallback;
  try {
    return JSON.parse(f.getBlob().getDataAsString() || "null");
  } catch (e) {
    return fallback;
  }
}

function writeJsonFile(name, value) {
  var text = JSON.stringify(value);
  var f = getFileByName(name);
  if (f) f.setContent(text);
  else DriveApp.createFile(name, text, MimeType.PLAIN_TEXT);
}

function readBookings() {
  var data = readJsonFile(FILE_NAME, []);
  return Array.isArray(data) ? data : [];
}

function writeBookings(bookings) {
  writeJsonFile(FILE_NAME, bookings);
}

function readStaffNames() {
  var data = readJsonFile(STAFF_FILE_NAME, null);
  var names = cleanStaffNames(Array.isArray(data) ? data : (data && data.staffNames));
  return names.length ? names : DEFAULT_STAFF.slice();
}

function readNotes() {
  var data = readJsonFile(NOTES_FILE_NAME, []);
  if (!Array.isArray(data)) return [];
  return data.map(cleanNote).filter(function (n) { return n && n.text; });
}

function writeNotes(notes) {
  writeJsonFile(NOTES_FILE_NAME, notes);
}

function writeStaffNames(names, updatedAt) {
  writeJsonFile(STAFF_FILE_NAME, { staffNames: names, updatedAt: updatedAt || Date.now() });
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
