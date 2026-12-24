import { Bot, InlineKeyboard } from "grammy";
import { createClient } from "@supabase/supabase-js";
import http from "http";

const bot = new Bot(process.env.BOT_TOKEN);
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false }
});
const OWNER = Number(process.env.OWNER_TELEGRAM_ID);
const MIN_INTERVAL_GROUP = 3;
const MIN_INTERVAL_USER = 1;

const only = (ctx) => ctx.from?.id === OWNER;

async function log(level, event, meta = {}) {
  try {
    await sb.from("logs").insert({ level, event, meta });
  } catch {}
}

async function getState(userId) {
  const { data } = await sb.from("state").select("*").eq("user_id", userId).maybeSingle();
  return data;
}

async function setState(userId, step, data) {
  await sb.from("state").upsert(
    { user_id: userId, step, data, updated_at: new Date().toISOString() },
    { onConflict: "user_id" }
  );
}

async function clearState(userId) {
  await sb.from("state").delete().eq("user_id", userId);
}

bot.catch((err) => {
  console.error("bot error", err.error);
  log("error", "bot.catch", { message: String(err.error?.message || err.error) });
});

bot.command("start", async (ctx) => {
  if (!only(ctx)) return ctx.reply("unauthorized");
  await ctx.reply(
    "Menu:\n" +
    "/groups — kelola grup\n" +
    "/targets — kelola target user\n" +
    "/broadcast — mulai broadcast\n" +
    "/status — cek antrian\n" +
    "/logs — error terakhir\n" +
    "/purge — hapus job lama (>14 hari)\n" +
    "/cancel — batal\n" +
    "/ping — cek hidup"
  );
});

bot.command("ping", (ctx) => only(ctx) && ctx.reply(`pong ${new Date().toISOString()}`));

bot.command("cancel", async (ctx) => {
  if (!only(ctx)) return;
  await clearState(ctx.from.id);
  ctx.reply("dibatalkan");
});

bot.command("status", async (ctx) => {
  if (!only(ctx)) return;
  const { data } = await sb.from("jobs").select("status");
  const c = { pending: 0, sent: 0, failed: 0 };
  for (const r of data || []) c[r.status] = (c[r.status] || 0) + 1;
  const { count: g } = await sb.from("groups").select("*", { count: "exact", head: true }).eq("is_active", true);
  const { count: u } = await sb.from("targets").select("*", { count: "exact", head: true }).eq("is_active", true);
  ctx.reply(`pending: ${c.pending}\nsent: ${c.sent}\nfailed: ${c.failed}\ngrup aktif: ${g || 0}\ntarget aktif: ${u || 0}`);
});

bot.command("logs", async (ctx) => {
  if (!only(ctx)) return;
  const { data } = await sb.from("logs").select("*").order("created_at", { ascending: false }).limit(10);
  if (!data?.length) return ctx.reply("kosong");
  const lines = data.map(l => `[${(l.created_at || "").slice(11, 19)}] ${l.level} ${l.event} ${JSON.stringify(l.meta).slice(0, 120)}`);
  ctx.reply(lines.join("\n"));
});

bot.command("purge", async (ctx) => {
  if (!only(ctx)) return;
  const cutoff = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  const { error, count } = await sb.from("jobs")
    .delete({ count: "exact" })
    .in("status", ["sent", "failed"])
    .lt("run_at", cutoff);
  if (error) {
    await log("error", "purge.failed", { error: error.message });
    return ctx.reply(`error: ${error.message}`);
  }
  await log("info", "purge.ok", { count });
  ctx.reply(`purged ${count || 0} jobs (lebih dari 14 hari)`);
});

// auto-register grup
bot.on("message", async (ctx) => {
  if (["group", "supergroup", "channel"].includes(ctx.chat.type)) {
    await sb.from("groups").upsert(
      { chat_id: ctx.chat.id, title: ctx.chat.title, type: ctx.chat.type, is_active: true },
      { onConflict: "chat_id" }
    );
  }
});

// ---------- GRUP ----------
bot.command("groups", async (ctx) => {
  if (!only(ctx)) return;
  const { data } = await sb.from("groups").select("*").order("added_at", { ascending: false });
  if (!data?.length) return ctx.reply("belum ada grup. tambahkan bot ke grup lalu kirim pesan apa saja.");
  const kb = new InlineKeyboard();
  for (const g of data) kb.text(`${g.is_active ? "✅" : "❌"} ${g.title || g.chat_id}`, `grp:${g.chat_id}`).row();
  await ctx.reply(`Grup: ${data.length}`, { reply_markup: kb });
});

bot.callbackQuery(/^grp:(-?\d+)$/, async (ctx) => {
  if (!only(ctx)) return ctx.answerCallbackQuery();
  const id = Number(ctx.match[1]);
  const { data } = await sb.from("groups").select("*").eq("chat_id", id).maybeSingle();
  if (!data) return ctx.answerCallbackQuery("tidak ditemukan");
  const kb = new InlineKeyboard()
    .text(data.is_active ? "Nonaktifkan" : "Aktifkan", `grp_toggle:${id}`).row()
    .text("Hapus", `grp_del:${id}`).row()
    .text("« Kembali", "grp_back");
  await ctx.editMessageText(
    `Grup: ${data.title}\nchat_id: ${data.chat_id}\ntype: ${data.type}\naktif: ${data.is_active}`,
    { reply_markup: kb }
  );
  await ctx.answerCallbackQuery();
});

bot.callbackQuery(/^grp_toggle:(-?\d+)$/, async (ctx) => {
  if (!only(ctx)) return ctx.answerCallbackQuery();
  const id = Number(ctx.match[1]);
  const { data } = await sb.from("groups").select("is_active").eq("chat_id", id).maybeSingle();
  if (!data) return ctx.answerCallbackQuery("tidak ditemukan");
  await sb.from("groups").update({ is_active: !data.is_active }).eq("chat_id", id);
  await ctx.answerCallbackQuery("diubah");
  await ctx.editMessageText(`Grup ${id}: ${!data.is_active ? "aktif" : "nonaktif"}`);
});

bot.callbackQuery(/^grp_del:(-?\d+)$/, async (ctx) => {
  if (!only(ctx)) return ctx.answerCallbackQuery();
  const id = Number(ctx.match[1]);
  await sb.from("groups").delete().eq("chat_id", id);
  await ctx.answerCallbackQuery("dihapus");
  await ctx.editMessageText(`Grup ${id} dihapus`);
});

bot.callbackQuery("grp_back", async (ctx) => {
  if (!only(ctx)) return ctx.answerCallbackQuery();
  const { data } = await sb.from("groups").select("*").order("added_at", { ascending: false });
  const kb = new InlineKeyboard();
  for (const g of data || []) kb.text(`${g.is_active ? "✅" : "❌"} ${g.title || g.chat_id}`, `grp:${g.chat_id}`).row();
  await ctx.editMessageText(`Grup: ${data?.length || 0}`, { reply_markup: kb });
  await ctx.answerCallbackQuery();
});

// ---------- TARGET USER ----------
bot.command("targets", async (ctx) => {
  if (!only(ctx)) return;
  const { data } = await sb.from("targets").select("*").order("added_at", { ascending: false });
  if (!data?.length) return ctx.reply("belum ada target.\n/addtarget <user_id> <label>\n/deltarget <user_id>");
  const lines = data.map(t => `${t.is_active ? "✅" : "❌"} ${t.chat_id} — ${t.label || "-"}`).join("\n");
  await ctx.reply(`Target:\n${lines}`);
});

bot.command("addtarget", async (ctx) => {
  if (!only(ctx)) return;
  const arg = ctx.match?.trim();
  if (!arg) return ctx.reply("format: /addtarget <user_id> <label>");
  const [idStr, ...rest] = arg.split(" ");
  const chat_id = Number(idStr);
  if (!chat_id) return ctx.reply("user_id tidak valid");
  await sb.from("targets").upsert(
    { chat_id, label: rest.join(" ") || null, is_active: true },
    { onConflict: "chat_id" }
  );
  await ctx.reply(`target ${chat_id} ditambahkan. pastikan user sudah /start bot.`);
});

bot.command("deltarget", async (ctx) => {
  if (!only(ctx)) return;
  const arg = ctx.match?.trim();
  const chat_id = Number(arg);
  if (!chat_id) return ctx.reply("format: /deltarget <user_id>");
  await sb.from("targets").delete().eq("chat_id", chat_id);
  await ctx.reply(`target ${chat_id} dihapus`);
});

// ---------- BROADCAST ----------
bot.command("broadcast", async (ctx) => {
  if (!only(ctx)) return;
  await setState(ctx.from.id, "payload", {});
  await ctx.reply("Kirim isi pesan: teks, foto, video, atau dokumen (caption opsional).");
});

bot.on("message", async (ctx) => {
  if (!only(ctx)) return;
  const text = ctx.message.text;
  if (text?.startsWith("/")) return;

  const s = await getState(ctx.from.id);
  if (!s) return;

  if (s.step === "payload") {
    const payload = extractPayload(ctx.message);
    if (!payload) return ctx.reply("tipe pesan tidak didukung");
    s.data.payload = payload;
    await setState(ctx.from.id, "targets", s.data);
    const { data: groups } = await sb.from("groups").select("*").eq("is_active", true);
    const { data: targets } = await sb.from("targets").select("*").eq("is_active", true);
    const kb = new InlineKeyboard();
    for (const g of groups || []) kb.text(`G ${g.title || g.chat_id}`, `sel:g:${g.chat_id}`).row();
    for (const t of targets || []) kb.text(`U ${t.label || t.chat_id}`, `sel:u:${t.chat_id}`).row();
    kb.text("Semua grup", "sel:g:all").row()
      .text("Semua target user", "sel:u:all").row()
      .text("Selesai →", "sel:done");
    return ctx.reply("Pilih target (tekan untuk toggle, lalu Selesai):", { reply_markup: kb });
  }

  if (s.step === "timing") {
    const interval = Number(text);
    if (!interval || interval < 1) return ctx.reply("kirim angka ≥1");
    const sel = s.data.selected || { groups: [], users: [] };
    const targets = [...sel.groups, ...sel.users];
    if (!targets.length) {
      await clearState(ctx.from.id);
      return ctx.reply("tidak ada target, dibatalkan");
    }

    const now = Date.now();
    let offset = 0;
    const rows = [];
    for (const chat_id of sel.groups) {
      const step = Math.max(interval, MIN_INTERVAL_GROUP);
      rows.push({ chat_id, payload: s.data.payload, run_at: new Date(now + offset * 1000).toISOString(), status: "pending" });
      offset += step;
    }
    for (const chat_id of sel.users) {
      const step = Math.max(interval, MIN_INTERVAL_USER);
      rows.push({ chat_id, payload: s.data.payload, run_at: new Date(now + offset * 1000).toISOString(), status: "pending" });
      offset += step;
    }
    const { error } = await sb.from("jobs").insert(rows);
    await clearState(ctx.from.id);
    if (error) {
      await log("error", "queue.insert", { error: error.message });
      return ctx.reply(`gagal queue: ${error.message}`);
    }
    await log("info", "queue.created", { count: rows.length, interval });
    return ctx.reply(`queued ${rows.length} jobs, total ~${offset}s`);
  }
});

function extractPayload(msg) {
  if (msg.photo?.length) return { type: "photo", file_id: msg.photo.at(-1).file_id, caption: msg.caption || "" };
  if (msg.video) return { type: "video", file_id: msg.video.file_id, caption: msg.caption || "" };
  if (msg.document) return { type: "document", file_id: msg.document.file_id, caption: msg.caption || "" };
  if (msg.text) return { type: "text", text: msg.text };
  return null;
}

bot.callbackQuery(/^sel:(.+)$/, async (ctx) => {
  if (!only(ctx)) return ctx.answerCallbackQuery();
  const s = await getState(ctx.from.id);
  if (!s || s.step !== "targets") return ctx.answerCallbackQuery("tidak ada sesi");
  s.data.selected = s.data.selected || { groups: [], users: [] };
  const arg = ctx.match[1];

  if (arg === "done") {
    await setState(ctx.from.id, "timing", s.data);
    await ctx.editMessageText("Interval antar pesan (detik). Min 3 untuk grup, 1 untuk user:");
    return ctx.answerCallbackQuery();
  }
  if (arg === "g:all") {
    const { data } = await sb.from("groups").select("chat_id").eq("is_active", true);
    s.data.selected.groups = (data || []).map(x => x.chat_id);
  } else if (arg === "u:all") {
    const { data } = await sb.from("targets").select("chat_id").eq("is_active", true);
    s.data.selected.users = (data || []).map(x => x.chat_id);
  } else if (arg.startsWith("g:")) {
    const id = Number(arg.slice(2));
    s.data.selected.groups = s.data.selected.groups.includes(id)
      ? s.data.selected.groups.filter(x => x !== id)
      : [...s.data.selected.groups, id];
  } else if (arg.startsWith("u:")) {
    const id = Number(arg.slice(2));
    s.data.selected.users = s.data.selected.users.includes(id)
      ? s.data.selected.users.filter(x => x !== id)
      : [...s.data.selected.users, id];
  }
  await setState(ctx.from.id, "targets", s.data);
  await ctx.answerCallbackQuery(`g:${s.data.selected.groups.length} u:${s.data.selected.users.length}`);
});

// ---------- WORKER LOOP ----------
let busy = false;

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (true) {
      const { data: jobs, error } = await sb.from("jobs")
        .select("*")
        .eq("status", "pending")
        .lte("run_at", new Date().toISOString())
        .order("run_at", { ascending: true })
        .limit(20);
      if (error) {
        await log("error", "pump.select", { error: error.message });
        break;
      }
      if (!jobs?.length) break;

      for (const j of jobs) {
        try {
          await send(j.chat_id, j.payload);
          await sb.from("jobs").update({
            status: "sent",
            sent_at: new Date().toISOString(),
            attempts: j.attempts + 1
          }).eq("id", j.id);
        } catch (e) {
          const desc = String(e?.description || e?.message || e);
          const attempts = j.attempts + 1;
          const permanent = desc.includes("chat not found")
            || desc.includes("bot was blocked")
            || desc.includes("bot was kicked")
            || desc.includes("user is deactivated")
            || desc.includes("PEER_ID_INVALID");
          const retry = attempts < 5 && !permanent;
          await sb.from("jobs").update({
            status: retry ? "pending" : "failed",
            attempts,
            last_error: desc,
            run_at: retry ? new Date(Date.now() + 15000 * attempts).toISOString() : j.run_at
          }).eq("id", j.id);
          await log("error", "send.failed", { chat_id: j.chat_id, desc, attempts, permanent });
          if (desc.includes("429")) {
            const wait = Number(e?.parameters?.retry_after || 30);
            await new Promise(r => setTimeout(r, wait * 1000));
          }
        }
        await new Promise(r => setTimeout(r, 100));
      }
    }
  } catch (e) {
    await log("error", "pump.crash", { message: String(e?.message || e) });
  } finally {
    busy = false;
  }
}

async function send(chatId, p) {
  if (p.type === "text") return bot.api.sendMessage(chatId, p.text);
  if (p.type === "photo") return bot.api.sendPhoto(chatId, p.file_id, { caption: p.caption });
  if (p.type === "video") return bot.api.sendVideo(chatId, p.file_id, { caption: p.caption });
  if (p.type === "document") return bot.api.sendDocument(chatId, p.file_id, { caption: p.caption });
  throw new Error("unknown payload type " + p.type);
}

// healthcheck HTTP untuk Railway
const port = Number(process.env.PORT || 3000);
http.createServer(async (req, res) => {
  if (req.url === "/cron/purge") {
    const cutoff = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
    const { error } = await sb.from("jobs")
      .delete()
      .in("status", ["sent", "failed"])
      .lt("run_at", cutoff);
    res.writeHead(error ? 500 : 200, { "content-type": "text/plain" });
    return res.end(error ? error.message : "purged");
  }
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("ok");
}).listen(port, () => console.log("http on", port));

setInterval(pump, 3000);
bot.start({ onStart: () => console.log("bot up") });
