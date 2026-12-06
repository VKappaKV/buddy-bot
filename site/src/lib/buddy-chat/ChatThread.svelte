<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import rabbit from '../assets/journal-rabbit.webp';
  import listeningSticker from './assets/buddy-listen.webp';
  import writingSticker from './assets/buddy-save.webp';
  import diarySticker from './assets/buddy-today.webp';
  import { voiceExample, type Capture, type InputKind } from './model';
  import './chat.css';

  type Reply =
    | { type: 'transcript'; text: string }
    | { type: 'saved'; first: boolean }
    | { type: 'tip' }
    | { type: 'today'; notes: readonly Capture[] };

  type Message = Reply | { type: 'outgoing'; kind: InputKind | 'command'; text: string };

  let {
    draft = $bindable(''),
    kind = $bindable<InputKind>('text'),
    notes = $bindable<Capture[]>([]),
    example = false,
  }: {
    draft?: string;
    kind?: InputKind;
    notes?: Capture[];
    example?: boolean;
  } = $props();

  const sample: Message[] = [
    { type: 'outgoing', ...voiceExample },
    { type: 'transcript', text: voiceExample.text },
    { type: 'saved', first: true },
    { type: 'tip' },
    { type: 'outgoing', kind: 'command', text: '/oggi' },
    { type: 'today', notes: [voiceExample] },
  ];

  const replyDelay: Record<Reply['type'], number> = {
    transcript: 650,
    saved: 540,
    tip: 650,
    today: 640,
  };

  let textarea: HTMLTextAreaElement;
  let form: HTMLFormElement;
  let options: HTMLDetailsElement;
  let conversation: HTMLDivElement | null = null;
  let messages = $state<Message[]>([]);
  let typing = $state(false);
  let textDraft = '';
  let followingLatest = true;
  let replyTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingReplies: Reply[] = [];
  let hasMessage = $derived(Boolean(draft.trim()));
  const dialogue = $derived(example ? [...sample, ...messages] : messages);

  onDestroy(() => clearTimeout(replyTimer));

  function trackScroll(event: Event) {
    if (!conversation || event.currentTarget !== conversation) return;
    const { scrollHeight, scrollTop, clientHeight } = conversation;
    followingLatest = scrollHeight - scrollTop - clientHeight <= 24;
  }

  async function showLatest(moveFocus = false) {
    await tick();
    if (!conversation) return;
    if (moveFocus) conversation.focus({ preventScroll: true });
    if (followingLatest) conversation.scrollTop = conversation.scrollHeight;
  }

  function scheduleReply() {
    const reply = pendingReplies.shift();
    typing = reply !== undefined;
    if (!reply) return;

    replyTimer = setTimeout(() => {
      replyTimer = undefined;
      messages = [...messages, reply];
      scheduleReply();
      void showLatest();
    }, replyDelay[reply.type]);
  }

  function postMessage(
    outgoing: Extract<Message, { type: 'outgoing' }>,
    replies: Reply[],
    moveFocus: boolean,
  ) {
    followingLatest = true;
    messages = [...messages, outgoing];
    pendingReplies.push(...replies);
    if (replyTimer === undefined) scheduleReply();
    void showLatest(moveFocus);
  }

  function showToday(moveFocus = true) {
    const today = example ? [voiceExample, ...notes] : [...notes];
    postMessage({ type: 'outgoing', kind: 'command', text: '/oggi' }, [
      { type: 'today', notes: today },
    ], moveFocus);
  }

  function selectInput(next: InputKind) {
    if (kind !== next) {
      if (next === 'voice') textDraft = draft;
      draft = next === 'voice' ? voiceExample.text : textDraft;
      kind = next;
    }
    options.open = false;
    textarea.focus();
  }

  function send(event: SubmitEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;

    const moveFocus = document.activeElement !== textarea;
    if (kind === 'text' && text.toLowerCase() === '/oggi') {
      showToday(moveFocus);
    } else {
      const first = !example && notes.length === 0;
      const replies: Reply[] = [];
      if (kind === 'voice') replies.push({ type: 'transcript', text });
      replies.push({ type: 'saved', first });
      if (first) replies.push({ type: 'tip' });
      notes = [...notes, { kind, text }];
      postMessage({ type: 'outgoing', kind, text }, replies, moveFocus);
    }
    options.open = false;
    draft = kind === 'voice' ? textDraft : '';
    kind = 'text';
  }

  function handleComposerKey(event: KeyboardEvent) {
    if (
      event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 &&
      !event.altKey && !event.metaKey && !event.ctrlKey
    ) {
      event.preventDefault();
      if (hasMessage) form.requestSubmit();
    }
  }
</script>

<section class="buddy-thread" aria-label="Conversazione di prova con Buddy">
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The message history is a keyboard-scrollable region.) -->
  <div class="buddy-conversation" role="region" aria-label="Messaggi" tabindex="0" bind:this={conversation} onscroll={trackScroll}>
    <div class="buddy-welcome">
      <img class="buddy-avatar" src={rabbit} width="44" height="44" alt="" />
      <div class="buddy-group">
        <strong class="buddy-speaker">Buddy</strong>
        <p class="buddy-bubble">Hai qualcosa da ricordare? Scrivimi un appunto o mandami un vocale. Lo aggiungo alla nota di oggi.</p>
      </div>
    </div>

    <div class="buddy-history" role="log" aria-label="Conversazione" aria-relevant="additions">
      {#each dialogue as message, index (index)}
        {#if message.type === 'outgoing'}
          <div class="buddy-user">
            <strong class="buddy-speaker">Tu</strong>
            <p class="buddy-bubble">
              {#if message.kind === 'command'}<code>{message.text}</code>
              {:else if message.kind === 'voice'}<span class="buddy-voice-note"><span class="buddy-mic-icon" aria-hidden="true"></span> Vocale di prova</span>
              {:else}{message.text}{/if}
            </p>
          </div>
        {:else}
          <div class="buddy-group" class:buddy-reply={!example || index >= sample.length}>
            {#if index === 0 || dialogue[index - 1].type === 'outgoing'}
              <strong class="buddy-speaker">Buddy</strong>
            {/if}
            {#if message.type === 'transcript'}
              <div class="buddy-sticker-row">
                <div class="buddy-bubble">
                  <p>Ho trascritto il tuo vocale.</p>
                  <blockquote class="buddy-quoted">{message.text}</blockquote>
                </div>
                <img class="buddy-sticker" src={listeningSticker} width="384" height="384" alt="" />
              </div>
            {:else if message.type === 'saved'}
              <div class="buddy-sticker-row">
                <p class="buddy-bubble">{message.first ? 'Segnato nella nota di oggi!' : 'Ho aggiunto anche questo alla nota di oggi.'}</p>
                <img class="buddy-sticker" src={writingSticker} width="384" height="384" alt="" />
              </div>
            {:else if message.type === 'tip'}
              <div class="buddy-bubble">
                <p>Per rileggere gli appunti della giornata, scrivi <code>/oggi</code> qui in chat.</p>
                <button class="buddy-journal-action" type="button" onclick={() => showToday()}>Mostra la nota di oggi</button>
              </div>
            {:else}
              <div class="buddy-sticker-row">
                <div class="buddy-bubble">
                  {#if message.notes.length}
                    <p>Ecco la tua nota di oggi.</p>
                    <ul class="buddy-note-list">
                      {#each message.notes as note, noteIndex (noteIndex)}
                        <li>{note.text}</li>
                      {/each}
                    </ul>
                  {:else}
                    <p>Oggi non hai ancora appunti. Mandami qualcosa che vuoi ricordare e lo aggiungo qui.</p>
                  {/if}
                </div>
                <img class="buddy-sticker" src={diarySticker} width="384" height="384" alt="" />
              </div>
            {/if}
          </div>
        {/if}
      {/each}
    </div>
    {#if typing}
      <p class="buddy-bubble buddy-typing" role="status">Buddy sta scrivendo<span aria-hidden="true">…</span></p>
    {/if}
  </div>

  <form class="buddy-composer" onsubmit={send} bind:this={form}>
    {#if kind === 'voice'}
      <span class="buddy-source">Vocale di esempio</span>
    {/if}
    <textarea
      rows="2"
      maxlength="500"
      aria-label={kind === 'voice' ? 'Trascrizione da inviare' : 'Il tuo messaggio'}
      placeholder={kind === 'voice' ? 'Modifica la trascrizione…' : 'Scrivi un appunto…'}
      bind:value={draft}
      bind:this={textarea}
      onkeydown={handleComposerKey}
    ></textarea>
    <div class="buddy-composer-actions">
      <details class="buddy-input-options" bind:this={options}>
        <summary class="buddy-round-button" aria-label="Opzioni di input" title="Opzioni di input">
          <span aria-hidden="true">+</span>
        </summary>
        <div class="buddy-input-menu">
          <button type="button" onclick={() => selectInput('text')}>Scrivi un appunto</button>
          <button type="button" onclick={() => selectInput('voice')}>Usa un vocale di esempio</button>
        </div>
      </details>

      {#if hasMessage}
        <button
          class="buddy-round-button buddy-send-button"
          type="submit"
          aria-label={kind === 'voice' ? 'Invia vocale di prova' : 'Invia messaggio'}
          title={kind === 'voice' ? 'Invia vocale di prova' : 'Invia messaggio'}
        ><span aria-hidden="true">↑</span></button>
      {:else}
        <button
          class="buddy-round-button buddy-mic-button"
          type="button"
          aria-label="Usa un vocale di esempio"
          title="Usa un vocale di esempio"
          onclick={() => selectInput('voice')}
        ><span class="buddy-mic-icon" aria-hidden="true"></span></button>
      {/if}
    </div>
  </form>
</section>
