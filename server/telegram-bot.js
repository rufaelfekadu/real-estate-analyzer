/**
 * Telegram intake bot (long polling). Requires API: `npm run server` or `npm run dev`.
 *
 * Env:
 *   TELEGRAM_BOT_TOKEN — from @BotFather
 *   TELEGRAM_BOT_SECRET — same value as server TELEGRAM_BOT_SECRET (Bearer for local API)
 *   TELEGRAM_ALLOWED_USER_IDS — comma-separated chat ids (integers)
 *   API_BASE_URL — default http://127.0.0.1:3001
 *   BOT_PRESENTER_NAME — optional; used in first-person copy (default "I")
 */
import { Telegraf } from "telegraf";

const token = process.env.TELEGRAM_BOT_TOKEN;
const botSecret = process.env.TELEGRAM_BOT_SECRET;
const apiBase = (process.env.API_BASE_URL || "http://127.0.0.1:3001").replace(/\/$/, "");
const presenter = process.env.BOT_PRESENTER_NAME || "I";

function parseAllowedIds() {
  const raw = process.env.TELEGRAM_ALLOWED_USER_IDS || "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n))
  );
}

const allowedIds = parseAllowedIds();

function isAllowed(chatId) {
  return allowedIds.has(Number(chatId));
}

const sessions = new Map();

function messages() {
  return {
    notAllowed: `This number is not enabled for submissions. Ask the admin to add your Telegram chat id to TELEGRAM_ALLOWED_USER_IDS.`,
    welcome: `Hi — ${presenter} here. I'll walk you through a few questions so we can add this listing to our records. You can use /cancel anytime.

What should we call this listing? (short title)`,
    askSubcity: `Which subcity or area is it in?`,
    askArea: `What is the floor area in m²? (number)`,
    askBeds: `How many bedrooms? (number)`,
    askBaths: `How many bathrooms? (number)`,
    askPrice: `What is the asking price in ETB? (number, no commas)`,
    askNotes: `Any extra notes? (broker, legal, access — or send "-" if none)`,
    askPhotos: `Send one or more photos or short videos, or send /done when finished.`,
    invalidNumber: `Please send a valid number.`,
    cancelled: `Okay — cancelled. Send /start when you want to try again.`,
    useStart: `Send /start to submit a new listing.`,
    photosOnly: `Send a photo or video, or /done to finish.`,
    submitError: (detail) => `Could not save the listing. ${detail || "Try again later."}`,
    submitOk: `Thanks — I've got what I need. I'll review everything on my side and finalize it in our system.`,
  };
}

function getSession(chatId) {
  return sessions.get(Number(chatId));
}

function ensureDraft(session) {
  if (!session.draft.media) session.draft.media = [];
  return session.draft;
}

async function uploadTelegramFileToApi(ctx, fileId) {
  const link = await ctx.telegram.getFileLink(fileId);
  const res = await fetch(link.href);
  if (!res.ok) throw new Error("Could not download file from Telegram");
  const buf = await res.arrayBuffer();
  const mime = res.headers.get("content-type") || "application/octet-stream";
  const isVideo = mime.startsWith("video/");
  const ext = isVideo ? "mp4" : mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  const blob = new Blob([buf], { type: mime });
  const form = new FormData();
  form.append("file", blob, `upload.${ext}`);
  const up = await fetch(`${apiBase}/api/bot/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${botSecret}` },
    body: form,
  });
  let data = {};
  try {
    data = await up.json();
  } catch {
    data = {};
  }
  if (!up.ok) {
    throw new Error(data.error || `HTTP ${up.status}`);
  }
  return data;
}

async function submitListing(ctx, session) {
  const m = messages();
  const draft = ensureDraft(session);
  const payload = {
    title: draft.title,
    subcity: draft.subcity,
    area_m2: draft.area_m2,
    bedrooms: draft.bedrooms,
    bathrooms: draft.bathrooms,
    price_etb: draft.price_etb,
    notes: draft.notes || "",
    media: draft.media || [],
    telegram_chat_id: ctx.chat.id,
    telegram_username: ctx.from?.username ?? null,
  };
  const r = await fetch(`${apiBase}/api/bot/listing`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${botSecret}`,
    },
    body: JSON.stringify(payload),
  });
  let data = {};
  try {
    data = await r.json();
  } catch {
    data = {};
  }
  if (!r.ok) {
    await ctx.reply(m.submitError(data.error));
    return;
  }
  sessions.delete(Number(ctx.chat.id));
  await ctx.reply(m.submitOk);
}

function parsePositiveNumber(text) {
  const n = Number(String(text).replace(/,/g, "").trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function parsePositiveInt(text) {
  const n = parseInt(String(text).replace(/,/g, "").trim(), 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

if (!token || !botSecret) {
  console.error("[telegram-bot] Set TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_SECRET.");
  process.exit(1);
}

if (allowedIds.size === 0) {
  console.error("[telegram-bot] Set TELEGRAM_ALLOWED_USER_IDS to at least one chat id.");
  process.exit(1);
}

const bot = new Telegraf(token);
const M = messages();

bot.start(async (ctx) => {
  if (!isAllowed(ctx.chat.id)) {
    await ctx.reply(M.notAllowed);
    return;
  }
  sessions.set(Number(ctx.chat.id), {
    step: "title",
    draft: { media: [] },
  });
  await ctx.reply(M.welcome);
});

bot.command("cancel", async (ctx) => {
  if (!isAllowed(ctx.chat.id)) {
    await ctx.reply(M.notAllowed);
    return;
  }
  sessions.delete(Number(ctx.chat.id));
  await ctx.reply(M.cancelled);
});

bot.command("id", async (ctx) => {
  if (!isAllowed(ctx.chat.id)) {
    await ctx.reply(M.notAllowed);
    return;
  }
  await ctx.reply(`Your chat id is: \`${ctx.chat.id}\``, { parse_mode: "Markdown" });
});

bot.command("done", async (ctx) => {
  if (!isAllowed(ctx.chat.id)) {
    await ctx.reply(M.notAllowed);
    return;
  }
  const session = getSession(ctx.chat.id);
  if (session?.step === "photos") {
    await submitListing(ctx, session);
  } else {
    await ctx.reply(M.useStart);
  }
});

bot.on("text", async (ctx, next) => {
  if (!isAllowed(ctx.chat.id)) {
    await ctx.reply(M.notAllowed);
    return;
  }
  const session = getSession(ctx.chat.id);
  const text = ctx.message.text.trim();

  if (!session) {
    if (text.startsWith("/")) return next();
    await ctx.reply(M.useStart);
    return;
  }

  if (session.step === "photos") {
    if (text.startsWith("/")) return next();
    await ctx.reply(M.photosOnly);
    return;
  }

  if (text.startsWith("/")) {
    return next();
  }

  const draft = ensureDraft(session);

  switch (session.step) {
    case "title":
      draft.title = text;
      session.step = "subcity";
      await ctx.reply(M.askSubcity);
      break;
    case "subcity":
      draft.subcity = text;
      session.step = "area_m2";
      await ctx.reply(M.askArea);
      break;
    case "area_m2": {
      const n = parsePositiveNumber(text);
      if (n === null) {
        await ctx.reply(M.invalidNumber);
        return;
      }
      draft.area_m2 = n;
      session.step = "bedrooms";
      await ctx.reply(M.askBeds);
      break;
    }
    case "bedrooms": {
      const n = parsePositiveInt(text);
      if (n === null) {
        await ctx.reply(M.invalidNumber);
        return;
      }
      draft.bedrooms = n;
      session.step = "bathrooms";
      await ctx.reply(M.askBaths);
      break;
    }
    case "bathrooms": {
      const n = parsePositiveInt(text);
      if (n === null) {
        await ctx.reply(M.invalidNumber);
        return;
      }
      draft.bathrooms = n;
      session.step = "price_etb";
      await ctx.reply(M.askPrice);
      break;
    }
    case "price_etb": {
      const n = parsePositiveNumber(text);
      if (n === null) {
        await ctx.reply(M.invalidNumber);
        return;
      }
      draft.price_etb = n;
      session.step = "notes";
      await ctx.reply(M.askNotes);
      break;
    }
    case "notes":
      draft.notes = text === "-" ? "" : text;
      session.step = "photos";
      await ctx.reply(M.askPhotos);
      break;
    default:
      await ctx.reply(M.useStart);
  }
});

async function handleMedia(ctx, fileId, label) {
  if (!isAllowed(ctx.chat.id)) {
    await ctx.reply(M.notAllowed);
    return;
  }
  const session = getSession(ctx.chat.id);
  if (!session || session.step !== "photos") {
    await ctx.reply(session ? M.photosOnly : M.useStart);
    return;
  }
  const draft = ensureDraft(session);
  try {
    await ctx.reply("Uploading…");
    const data = await uploadTelegramFileToApi(ctx, fileId);
    draft.media.push({
      url: data.url,
      name: data.originalName || label,
      kind: data.kind === "video" ? "video" : "image",
    });
    await ctx.reply(`Saved (${draft.media.length} file(s)). Send more or /done.`);
  } catch (e) {
    console.error(e);
    await ctx.reply(`Upload failed: ${e.message || e}`);
  }
}

bot.on("photo", async (ctx) => {
  const photos = ctx.message.photo;
  const fileId = photos[photos.length - 1].file_id;
  await handleMedia(ctx, fileId, "photo");
});

bot.on("video", async (ctx) => {
  await handleMedia(ctx, ctx.message.video.file_id, ctx.message.video.file_name || "video");
});

bot.on("document", async (ctx) => {
  const doc = ctx.message.document;
  if (!doc) return;
  const mime = doc.mime_type || "";
  if (!mime.startsWith("image/") && !mime.startsWith("video/")) {
    await ctx.reply("Please send an image or video file.");
    return;
  }
  await handleMedia(ctx, doc.file_id, doc.file_name || "file");
});

bot.catch((err, ctx) => {
  console.error("[telegram-bot]", err);
  ctx.reply("Something went wrong. Try /start again.").catch(() => {});
});

bot.launch().then(() => {
  console.log(`[telegram-bot] Polling. API: ${apiBase}`);
});

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
