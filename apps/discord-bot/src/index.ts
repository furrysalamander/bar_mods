import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type ModalSubmitInteraction,
} from "discord.js";
import { CoreClient, type CoreEvent } from "./core";

const CORE_URL = process.env.CORE_URL ?? "http://127.0.0.1:8787";
const TOKEN = process.env.DISCORD_TOKEN ?? "";
const WEB_URL = process.env.BAR_MODS_WEB_URL ?? "";
const DEFAULT_MODEL = process.env.BAR_DEFAULT_MODEL ?? "litellm/local/qwen";

if (!TOKEN) {
  console.error("DISCORD_TOKEN is required");
  process.exit(1);
}

const core = new CoreClient(CORE_URL);
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

interface ActiveSession {
  sessionID: string;
  title: string;
  userId: string;
  channel: any;
  statusMessage: any;
  streamText: string;
  tools: Map<string, string>;
  renderTimer?: ReturnType<typeof setTimeout>;
  lastRender: number;
  finalizing: boolean;
  modsSent: Set<string>;
}

const activeSessions = new Map<string, ActiveSession>();
const lastSessionByUser = new Map<string, string>();
const pendingForms = new Map<string, any>();
const pendingPermissions = new Map<string, any>();
const sessionTitles = new Map<string, string>();

const commands = [
  new SlashCommandBuilder()
    .setName("mod")
    .setDescription("Build and manage Beyond All Reason mods")
    .addSubcommand((sub) =>
      sub
        .setName("create")
        .setDescription("Start a new mod generation session")
        .addStringOption((opt) =>
          opt.setName("prompt").setDescription("Describe the mod you want").setRequired(true),
        )
        .addStringOption((opt) => opt.setName("title").setDescription("Optional session title")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("refine")
        .setDescription("Send a follow-up request to an existing mod session")
        .addStringOption((opt) =>
          opt.setName("prompt").setDescription("What should change?").setRequired(true),
        )
        .addStringOption((opt) =>
          opt.setName("session").setDescription("Session ID (defaults to your last session)"),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("List mods in the shared library")
        .addBooleanOption((opt) => opt.setName("full").setDescription("Include validation warnings")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("build")
        .setDescription("Build a saved collection into a modpack")
        .addStringOption((opt) =>
          opt.setName("collection").setDescription("Collection name").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("stop")
        .setDescription("Stop a running session")
        .addStringOption((opt) =>
          opt.setName("session").setDescription("Session ID (defaults to your last session)"),
        ),
    )
    .addSubcommand((sub) => sub.setName("status").setDescription("Check the Bar Mods core service")),
  new SlashCommandBuilder()
    .setName("mods")
    .setDescription("Quick mod library overview")
    .addSubcommand((sub) => sub.setName("list").setDescription("List available mods")),
];

function sanitizeThreadName(name: string): string {
  return (name.trim() || "BAR mod session").slice(0, 90);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function stopRow(sessionID: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`stop:${sessionID}`)
      .setLabel("Stop")
      .setStyle(ButtonStyle.Danger),
  );
}

function initialEmbed(title: string, sessionID: string): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(truncate(title, 250))
    .setColor(0xf0a63a)
    .setDescription("Queued — waiting for the agent…")
    .setFooter({ text: `Session ${sessionID}` });
}

async function registerActive(input: {
  sessionID: string;
  title: string;
  userId: string;
  channel: any;
  statusMessage: any;
}) {
  const active: ActiveSession = {
    ...input,
    streamText: "",
    tools: new Map(),
    lastRender: 0,
    finalizing: false,
    modsSent: new Set(),
  };
  activeSessions.set(input.sessionID, active);
  sessionTitles.set(input.sessionID, input.title);
  lastSessionByUser.set(input.userId, input.sessionID);
  await renderStatus(active);
  return active;
}

async function renderStatus(active: ActiveSession) {
  if (active.finalizing) return;
  active.lastRender = Date.now();
  const description = active.streamText.trim()
    ? truncate(active.streamText.trim(), 3800)
    : "Thinking — exploring the BAR source and tools…";
  const embed = new EmbedBuilder()
    .setTitle(truncate(active.title, 250))
    .setColor(0xf0a63a)
    .setDescription(description)
    .setFooter({ text: `Session ${active.sessionID}` });
  if (active.tools.size) {
    embed.addFields({
      name: "Tools",
      value: truncate([...active.tools.values()].join(" · "), 1024),
      inline: false,
    });
  }
  try {
    await active.statusMessage.edit({ embeds: [embed], components: [stopRow(active.sessionID)] });
  } catch {
    // Message may have been deleted.
  }
}

function scheduleRender(active: ActiveSession) {
  if (active.renderTimer || active.finalizing) return;
  const elapsed = Date.now() - active.lastRender;
  const delay = Math.max(0, 900 - elapsed);
  active.renderTimer = setTimeout(() => {
    active.renderTimer = undefined;
    void renderStatus(active);
  }, delay);
}

async function createThreadForMessage(message: any, title: string): Promise<any | null> {
  if (!message.guild || typeof message.startThread !== "function") return null;
  try {
    return await message.startThread({ name: sanitizeThreadName(title) });
  } catch {
    return null;
  }
}

async function launchCreate(input: {
  prompt: string;
  title: string;
  userId: string;
  placeholder: any;
  fallbackChannel: any;
}) {
  const { session } = await core.createSession({ title: input.title, model: DEFAULT_MODEL });
  const title = session.title || input.title;
  sessionTitles.set(session.id, title);
  lastSessionByUser.set(input.userId, session.id);
  await core.prompt(session.id, input.prompt, DEFAULT_MODEL);

  const thread = await createThreadForMessage(input.placeholder, title);
  let channel = input.fallbackChannel;
  let statusMessage = input.placeholder;
  if (thread) {
    channel = thread;
    statusMessage = await thread.send({
      embeds: [initialEmbed(title, session.id)],
      components: [stopRow(session.id)],
    });
    await input.placeholder
      .edit({ content: `Mod session started — follow along in <#${thread.id}>.` })
      .catch(() => {});
  } else {
    await input.placeholder.edit({
      embeds: [initialEmbed(title, session.id)],
      components: [stopRow(session.id)],
    });
  }
  await registerActive({
    sessionID: session.id,
    title,
    userId: input.userId,
    channel,
    statusMessage,
  });
}

async function handleEvents() {
  const controller = new AbortController();
  process.on("SIGTERM", () => controller.abort());
  process.on("SIGINT", () => controller.abort());
  for await (const event of core.events(controller.signal)) {
    try {
      await handleEvent(event);
    } catch (error) {
      console.error("[bot] event handler error", error);
    }
  }
}

async function handleEvent(event: CoreEvent) {
  if (event.type === "session.text.delta") {
    const active = activeSessions.get(String(event.data?.sessionID ?? ""));
    if (!active) return;
    active.streamText += String(event.data?.delta ?? "");
    scheduleRender(active);
    return;
  }

  if (event.type === "session.tool.called" || event.type === "session.tool.input.ended") {
    const active = activeSessions.get(String(event.data?.sessionID ?? ""));
    if (!active) return;
    const name = String(event.data?.name ?? event.data?.tool ?? "tool");
    const id = String(event.data?.id ?? name);
    active.tools.set(id, name);
    scheduleRender(active);
    return;
  }

  if (event.type === "session.tool.success" || event.type === "session.tool.failed") {
    const active = activeSessions.get(String(event.data?.sessionID ?? ""));
    if (!active) return;
    const name = String(event.data?.name ?? event.data?.tool ?? "tool");
    const id = String(event.data?.id ?? name);
    active.tools.set(id, `${name} ${event.type === "session.tool.failed" ? "✗" : "✓"}`);
    scheduleRender(active);
    return;
  }

  if (event.type === "session.execution.started") {
    const active = activeSessions.get(String(event.data?.sessionID ?? ""));
    if (active) scheduleRender(active);
    return;
  }

  if (
    event.type === "session.idle" ||
    event.type === "session.execution.succeeded" ||
    event.type === "session.execution.failed" ||
    event.type === "session.execution.interrupted"
  ) {
    const active = activeSessions.get(String(event.data?.sessionID ?? ""));
    if (active) await finalizeSession(active, event.type);
    return;
  }

  if (event.type === "bar.mod.encoded") {
    const active = findActiveForSession(String(event.data?.sourceSessionId ?? event.data?.sessionID ?? ""));
    if (!active) return;
    await sendEncodedArtifact(
      active,
      String(event.data?.b64Filename ?? ""),
      typeof event.data?.filename === "string" ? event.data.filename : undefined,
    );
    return;
  }

  if (event.type === "bar.modpack.built") {
    const active = findActiveForSession(String(event.data?.sourceSessionId ?? ""));
    if (!active) return;
    await sendModpackArtifacts(
      active,
      String(event.data?.luaFilename ?? "modpack.lua"),
      String(event.data?.b64Filename ?? "modpack.b64"),
    );
    return;
  }

  if (event.type === "bar.file.attached") {
    const sessionID = String(event.data?.sessionID ?? event.data?.sourceSessionId ?? "");
    const active = findActiveForSession(sessionID);
    const filename = String(event.data?.filename ?? "");
    if (!active || !filename) return;
    try {
      const { buffer } = await core.sessionFile(sessionID, filename);
      const attachment = new AttachmentBuilder(buffer, { name: filename });
      await active.channel.send({ content: `📎 ${filename}`, files: [attachment] });
    } catch (error) {
      console.error("[bot] failed to send session file", filename, error);
      await active.channel
        .send({ content: `❌ Could not attach ${filename}: ${error instanceof Error ? error.message : String(error)}` })
        .catch(() => {});
    }
    return;
  }

  if (event.type === "bar.mod.saved") {
    const filename = String(event.data?.filename ?? "");
    if (!filename) return;
    const sourceSession = String(event.data?.sourceSessionId ?? "");
    let active = activeSessions.get(sourceSession);
    if (!active) {
      active = [...activeSessions.values()].find((item) => item.channel?.id && sourceSession && item.sessionID === sourceSession);
    }
    if (active) await sendModAttachment(active, filename);
    return;
  }

  if (event.type === "form.created") {
    const form = event.data?.form ?? event.data;
    const sessionID = String(form?.sessionID ?? "");
    const formID = String(form?.id ?? "");
    const active = activeSessions.get(sessionID);
    if (!active || !formID) return;
    pendingForms.set(`${sessionID}:${formID}`, form);
    const title = String(form.title ?? "The agent needs input");
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`openform:${sessionID}:${formID}`)
        .setLabel("Open form")
        .setStyle(ButtonStyle.Primary),
    );
    await active.channel
      .send({ content: truncate(`📝 **${title}** — the agent is waiting for your answer.`, 1900), components: [row] })
      .catch(() => {});
    return;
  }

  if (event.type === "permission.asked") {
    const data = event.data ?? {};
    const sessionID = String(data.sessionID ?? "");
    const requestID = String(data.id ?? "");
    const active = activeSessions.get(sessionID);
    if (!active || !requestID) return;
    pendingPermissions.set(`${sessionID}:${requestID}`, data);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`perm:${sessionID}:${requestID}:once`)
        .setLabel("Allow once")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`perm:${sessionID}:${requestID}:reject`)
        .setLabel("Reject")
        .setStyle(ButtonStyle.Danger),
    );
    await active.channel
      .send({
        content: truncate(
          `🔐 Permission requested: **${data.action ?? "action"}**\n${(data.resources ?? []).join(", ")}`,
          1900,
        ),
        components: [row],
      })
      .catch(() => {});
  }
}

async function sendModAttachment(active: ActiveSession, filename: string) {
  if (active.modsSent.has(filename)) return;
  active.modsSent.add(filename);
  try {
    const { mod } = await core.mod(filename);
    const attachment = new AttachmentBuilder(Buffer.from(mod.content, "utf8"), { name: filename });
    await active.channel.send({
      content: `📦 Saved mod: **${filename}**`,
      files: [attachment],
    });
  } catch (error) {
    console.error("[bot] failed to send mod attachment", filename, error);
  }
}

function findActiveForSession(sessionID?: string): ActiveSession | undefined {
  if (!sessionID) return undefined;
  return activeSessions.get(sessionID);
}

async function sendEncodedArtifact(active: ActiveSession, b64Filename: string, sourceFilename?: string) {
  try {
    const { content } = await core.output(b64Filename);
    const attachment = new AttachmentBuilder(Buffer.from(content, "utf8"), { name: b64Filename });
    await active.channel.send({
      content: `🔐 Encoded artifact attached: **${b64Filename}**${sourceFilename ? ` (from ${sourceFilename})` : ""}\nUse the contents inside the \`.b64\` file with \`!bset tweakdefs …\`.`,
      files: [attachment],
    });
  } catch (error) {
    console.error("[bot] failed to send encoded artifact", b64Filename, error);
    await active.channel
      .send({ content: `❌ Could not attach ${b64Filename}: ${error instanceof Error ? error.message : String(error)}` })
      .catch(() => {});
  }
}

async function sendModpackArtifacts(active: ActiveSession, luaFilename: string, b64Filename: string) {
  try {
    const [{ content: lua }, { content: b64 }] = await Promise.all([
      core.output(luaFilename),
      core.output(b64Filename),
    ]);
    const files = [
      new AttachmentBuilder(Buffer.from(lua, "utf8"), { name: luaFilename }),
      new AttachmentBuilder(Buffer.from(b64, "utf8"), { name: b64Filename }),
    ];
    await active.channel.send({
      content: `📦 Modpack built and attached: **${luaFilename}** + **${b64Filename}**`,
      files,
    });
  } catch (error) {
    console.error("[bot] failed to send modpack artifacts", error);
    await active.channel
      .send({ content: `❌ Could not attach modpack: ${error instanceof Error ? error.message : String(error)}` })
      .catch(() => {});
  }
}

async function finalizeSession(active: ActiveSession, eventType: string) {
  if (active.finalizing) return;
  active.finalizing = true;
  if (active.renderTimer) {
    clearTimeout(active.renderTimer);
    active.renderTimer = undefined;
  }
  activeSessions.delete(active.sessionID);

  let finalText = active.streamText.trim();
  try {
    const { messages } = await core.messages(active.sessionID);
    const lastAssistant = [...messages].reverse().find((m) => m.type === "assistant" && m.text.trim());
    if (lastAssistant && "text" in lastAssistant && lastAssistant.text.trim()) {
      finalText = lastAssistant.text.trim();
    }
  } catch {
    // Use streamed text fallback.
  }

  const failed = eventType === "session.execution.failed";
  const interrupted = eventType === "session.execution.interrupted";
  const color = failed ? 0xf07178 : interrupted ? 0xe8c468 : 0x4fd18b;
  const statusLabel = failed ? "Session failed" : interrupted ? "Session stopped" : "Session finished";
  const embed = new EmbedBuilder()
    .setTitle(truncate(active.title, 250))
    .setColor(color)
    .setDescription(truncate(finalText || `${statusLabel}. No text response was produced.`, 3900))
    .setFooter({ text: `${statusLabel} · ${active.sessionID}` });

  try {
    await active.statusMessage.edit({ embeds: [embed], components: [] });
  } catch {
    await active.channel.send({ embeds: [embed] }).catch(() => {});
  }
}

async function handleSlash(interaction: ChatInputCommandInteraction) {
  if (interaction.commandName === "mods") {
    await interaction.deferReply();
    const { mods } = await core.mods();
    const embed = new EmbedBuilder()
      .setTitle("Mod library")
      .setColor(0xf0a63a)
      .setDescription(
        mods.length
          ? mods
              .slice(0, 25)
              .map((m) => `• **${m.filename}** ${m.valid ? "" : "(needs review)"}`)
              .join("\n")
          : "No mods saved yet.",
      );
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (interaction.commandName !== "mod") return;
  const sub = interaction.options.getSubcommand();

  if (sub === "create") {
    const prompt = interaction.options.getString("prompt", true);
    const title = interaction.options.getString("title") || truncate(prompt, 80);
    await interaction.deferReply();
    const placeholder = await interaction.fetchReply();
    await interaction.editReply({ content: "Starting mod session…" });
    // editReply happens after fetchReply on some discord.js versions; fetch again to get the edited message.
    const message = await interaction.fetchReply();
    await launchCreate({
      prompt,
      title,
      userId: interaction.user.id,
      placeholder: message ?? placeholder,
      fallbackChannel: interaction.channel,
    }).catch(async (error) => {
      console.error("[bot] create failed", error);
      await interaction.editReply({ content: `❌ Could not start session: ${error.message}` }).catch(() => {});
    });
    return;
  }

  if (sub === "refine") {
    const prompt = interaction.options.getString("prompt", true);
    const sessionID = interaction.options.getString("session") || lastSessionByUser.get(interaction.user.id);
    if (!sessionID) {
      await interaction.reply({ content: "No session found — run `/mod create` first.", ephemeral: true });
      return;
    }
    await interaction.deferReply();
    const title = sessionTitles.get(sessionID) || `Refine ${sessionID.slice(-6)}`;
    const embed = new EmbedBuilder()
      .setTitle(truncate(title, 250))
      .setColor(0xf0a63a)
      .setDescription("Sending refinement…")
      .setFooter({ text: `Session ${sessionID}` });
    try {
      await core.prompt(sessionID, prompt, DEFAULT_MODEL);
      await interaction.editReply({ embeds: [embed], components: [stopRow(sessionID)] });
      const message = await interaction.fetchReply();
      await registerActive({
        sessionID,
        title,
        userId: interaction.user.id,
        channel: interaction.channel,
        statusMessage: message,
      });
    } catch (error) {
      await interaction.editReply({
        content: `❌ ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    return;
  }

  if (sub === "list") {
    await interaction.deferReply();
    const full = interaction.options.getBoolean("full") ?? false;
    const { mods } = await core.mods();
    const lines = mods.map((mod) => {
      const base = `• **${mod.filename}** ${mod.valid ? "✅" : "⚠️"}`;
      return full && mod.warnings.length ? `${base}\n  ${mod.warnings.join(" ")}` : base;
    });
    const embed = new EmbedBuilder()
      .setTitle(`Mod library (${mods.length})`)
      .setColor(0xf0a63a)
      .setDescription(truncate(lines.join("\n") || "No mods saved yet.", 4000));
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (sub === "build") {
    const collectionName = interaction.options.getString("collection", true);
    await interaction.deferReply();
    try {
      const payload = await core.collections();
      const selections = payload.collections[collectionName];
      if (!selections) {
        await interaction.editReply({ content: `❌ Collection “${collectionName}” was not found.` });
        return;
      }
      const result = await core.buildModpack(selections);
      const embed = new EmbedBuilder()
        .setTitle(`Built “${collectionName}”`)
        .setColor(0x4fd18b)
        .setDescription(
          `${Object.keys(result.selected).length} mod(s) · ${result.b64.length.toLocaleString()} base64 chars\n\n` +
            `\`\`\`\n!bset tweakdefs ${truncate(result.b64, 900)}\n\`\`\``,
        );
      const files = [
        new AttachmentBuilder(Buffer.from(result.b64, "utf8"), { name: "modpack.b64" }),
        new AttachmentBuilder(Buffer.from(result.lua, "utf8"), { name: "modpack.lua" }),
      ];
      await interaction.editReply({ embeds: [embed], files });
    } catch (error) {
      await interaction.editReply({
        content: `❌ Build failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    return;
  }

  if (sub === "stop") {
    const sessionID = interaction.options.getString("session") || lastSessionByUser.get(interaction.user.id);
    if (!sessionID) {
      await interaction.reply({ content: "No session to stop.", ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    try {
      await core.interrupt(sessionID);
      await interaction.editReply({ content: `Stopped session ${sessionID}.` });
    } catch (error) {
      await interaction.editReply({
        content: `❌ ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    return;
  }

  if (sub === "status") {
    await interaction.deferReply();
    try {
      await core.health();
      await interaction.editReply({ content: `✅ Bar Mods core is reachable at ${CORE_URL}` });
    } catch (error) {
      await interaction.editReply({
        content: `❌ Core unreachable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
}

async function handleButton(interaction: ButtonInteraction) {
  const [kind, sessionID, ...rest] = interaction.customId.split(":");
  if (kind === "stop") {
    await interaction.deferUpdate();
    try {
      await core.interrupt(sessionID!);
      await interaction.followUp({ content: "Stopping session…", ephemeral: true });
    } catch (error) {
      await interaction.followUp({
        content: `❌ ${error instanceof Error ? error.message : String(error)}`,
        ephemeral: true,
      });
    }
    return;
  }

  if (kind === "perm") {
    const requestID = rest[0]!;
    const decision = rest[1] === "reject" ? "reject" : "once";
    await interaction.deferUpdate();
    try {
      await core.replyPermission(sessionID!, requestID, decision);
      await interaction.message.edit({ components: [] }).catch(() => {});
      await interaction.followUp({
        content: decision === "reject" ? "Permission rejected." : "Permission allowed.",
        ephemeral: true,
      });
    } catch (error) {
      await interaction.followUp({
        content: `❌ ${error instanceof Error ? error.message : String(error)}`,
        ephemeral: true,
      });
    }
    return;
  }

  if (kind === "openform") {
    const formID = rest[0]!;
    const form =
      pendingForms.get(`${sessionID}:${formID}`) ??
      (await core.forms(sessionID!).then(({ forms }) => forms.find((f) => f.id === formID)).catch(() => null));
    if (!form) {
      await interaction.reply({ content: "This form is no longer available.", ephemeral: true });
      return;
    }
    pendingForms.set(`${sessionID}:${formID}`, form);
    const modal = new ModalBuilder()
      .setCustomId(`form:${sessionID}:${formID}`)
      .setTitle(truncate(String(form.title ?? "Input requested"), 45));
    for (const field of (form.fields ?? []).slice(0, 5)) {
      const key = String(field.key ?? field.name ?? "value");
      const label = truncate(String(field.title ?? field.label ?? key), 45);
      const input = new TextInputBuilder()
        .setCustomId(key)
        .setLabel(label)
        .setStyle(field.type === "boolean" || field.type === "multiselect" ? TextInputStyle.Short : TextInputStyle.Paragraph)
        .setRequired(Boolean(field.required));
      if (field.description) input.setPlaceholder(truncate(String(field.description), 100));
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
    }
    await interaction.showModal(modal);
  }
}

async function handleModal(interaction: ModalSubmitInteraction) {
  const [kind, sessionID, formID] = interaction.customId.split(":");
  if (kind !== "form" || !sessionID || !formID) return;
  const form = pendingForms.get(`${sessionID}:${formID}`);
  const fields = form?.fields ?? [];
  const answer: Record<string, string | number | boolean | string[]> = {};
  for (const field of fields) {
    const key = String(field.key ?? field.name ?? "value");
    let value: string;
    try {
      value = interaction.fields.getTextInputValue(key);
    } catch {
      continue;
    }
    const type = String(field.type ?? "string");
    if (type === "boolean") answer[key] = ["true", "yes", "1", "y"].includes(value.trim().toLowerCase());
    else if (type === "number" || type === "integer") answer[key] = Number(value);
    else if (type === "multiselect") answer[key] = value.split(",").map((s) => s.trim()).filter(Boolean);
    else answer[key] = value;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    await core.replyForm(sessionID, formID, answer);
    pendingForms.delete(`${sessionID}:${formID}`);
    await interaction.editReply({ content: "Answer submitted." });
  } catch (error) {
    await interaction.editReply({
      content: `❌ ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) await handleSlash(interaction);
    else if (interaction.isButton()) await handleButton(interaction);
    else if (interaction.isModalSubmit()) await handleModal(interaction);
  } catch (error) {
    console.error("[bot] interaction error", error);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: "Something went wrong.", ephemeral: true }).catch(() => {});
    }
  }
});

client.on(Events.MessageCreate, async (message: Message) => {
  if (message.author.bot || !client.user || !message.mentions.has(client.user)) return;
  let prompt = message.content;
  for (const token of [`<@${client.user.id}>`, `<@!${client.user.id}>`]) {
    prompt = prompt.replaceAll(token, "");
  }
  prompt = prompt.trim();
  if (!prompt) {
    await message.reply("Mention me with a mod request — e.g. *make Pawns move twice as fast*.").catch(() => {});
    return;
  }
  try {
    const placeholder = await message.reply({ content: "Starting mod session…" });
    await launchCreate({
      prompt,
      title: truncate(prompt, 80),
      userId: message.author.id,
      placeholder,
      fallbackChannel: message.channel,
    });
  } catch (error) {
    console.error("[bot] mention create failed", error);
    await message.reply({
      content: `❌ Could not start session: ${error instanceof Error ? error.message : String(error)}`,
    }).catch(() => {});
  }
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[bot] logged in as ${readyClient.user.tag}`);
  try {
    const body = commands.map((command) => command.toJSON());
    if (process.env.DISCORD_GUILD_ID) {
      const guild = await readyClient.guilds.fetch(process.env.DISCORD_GUILD_ID);
      await guild.commands.set(body);
      console.log(`[bot] registered commands in guild ${process.env.DISCORD_GUILD_ID}`);
    } else {
      await readyClient.application.commands.set(body);
      console.log("[bot] registered global commands");
    }
  } catch (error) {
    console.error("[bot] command registration failed", error);
  }
  void handleEvents();
});

await client.login(TOKEN);
