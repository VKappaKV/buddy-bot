import type { ReminderSettings, ReminderStore } from './reminder-store.ts';

type CommandInput = {
  store: ReminderStore;
  ownerId: string;
  commandId: string;
  sentAt: number;
  defaultTimeZone: string;
  args: string | readonly string[];
};

const DAYS: Record<string, number> = {
  dom: 0,
  domenica: 0,
  lun: 1,
  lunedì: 1,
  lunedi: 1,
  mar: 2,
  martedì: 2,
  martedi: 2,
  mer: 3,
  mercoledì: 3,
  mercoledi: 3,
  gio: 4,
  giovedì: 4,
  giovedi: 4,
  ven: 5,
  venerdì: 5,
  venerdi: 5,
  sab: 6,
  sabato: 6,
};

function words(args: string | readonly string[]): string[] {
  return (typeof args === 'string' ? args : args.join(' ')).trim().split(/\s+/u).filter(Boolean);
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('it', { timeZone: zone }).format();
    return true;
  } catch {
    return false;
  }
}

function parseSlots(value: string): string[] | null {
  const slots = value.split(',');
  if (
    !slots.length ||
    slots.some((slot) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot)) ||
    new Set(slots).size !== slots.length
  )
    return null;
  return slots.sort();
}

function parseDays(value: string): number[] | null {
  if (value.toLowerCase() === 'tutti') return [0, 1, 2, 3, 4, 5, 6];
  const days = value
    .toLocaleLowerCase('it')
    .split(',')
    .map((day) => DAYS[day]);
  if (days.some((day) => day === undefined) || new Set(days).size !== days.length) return null;
  return days as number[];
}

function today(now: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function dateOffset(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function occurrenceInstant(date: string, slot: string, zone: string): Date | null {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = slot.split(':').map(Number);
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  const offsets = new Set<number>();
  for (let h = -36; h <= 36; h += 6) {
    const sample = new Date(naive + h * 3_600_000);
    const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(
      sample,
    );
    const text = p.find((x) => x.type === 'timeZoneName')?.value ?? 'GMT';
    const m = /^GMT([+-])(\d{2}):(\d{2})$/.exec(text);
    offsets.add(m ? (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3])) : 0);
  }
  const matches = [...offsets]
    .map((offset) => new Date(naive - offset * 60_000))
    .filter((instant) => {
      const p = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(instant);
      const v = (type: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === type)?.value;
      return `${v('year')}-${v('month')}-${v('day')}` === date && `${v('hour')}:${v('minute')}` === slot;
    })
    .sort((a, b) => a.getTime() - b.getTime());
  return matches[0] ?? null;
}

function upcoming(
  policy: ReminderSettings['policy'],
  now: Date,
  days = 7,
  options: { paused?: boolean; todayOverride?: ReminderSettings['todayOverride'] } = {},
) {
  const start = today(now, policy.timeZone);
  const result: Array<{ date: string; slot: string; instant: Date }> = [];
  for (let offset = 0; offset < days; offset++) {
    const date = dateOffset(start, offset);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (options.paused) continue;
    const slots =
      options.todayOverride?.localDate === date
        ? options.todayOverride.slots
        : policy.weekdays.includes(weekday)
          ? policy.slots
          : [];
    for (const slot of slots) {
      const instant = occurrenceInstant(date, slot, policy.timeZone);
      if (instant && instant.getTime() >= now.getTime()) result.push({ date, slot, instant });
    }
  }
  return result.sort((a, b) => a.instant.getTime() - b.instant.getTime());
}

function help(): string {
  return 'Promemoria: /promemoria configura <fuso> <giorni> <orari> (es. Europe/Rome lun,mer,ven 09:00,18:00); /promemoria pausa; /promemoria riprendi; /promemoria oggi <orari|rimuovi>; /promemoria rimanda [minuti] [ID]; /promemoria anteprima [fuso giorni orari].';
}

export async function handleReminderCommand({
  store,
  ownerId,
  commandId,
  sentAt,
  defaultTimeZone,
  args,
}: CommandInput): Promise<string> {
  if (!ownerId.trim() || !Number.isFinite(sentAt)) return 'Non riesco a leggere il promemoria: riprova.';
  const parts = words(args);
  const action = (parts.shift() ?? 'aiuto').toLocaleLowerCase('it');
  if (['aiuto', 'help', '?'].includes(action)) return help();
  const stored = await store.read(ownerId);
  const settings: ReminderSettings = stored?.settings ?? {
    policy: {
      owner: ownerId,
      timeZone: validZone(defaultTimeZone) ? defaultTimeZone : 'Europe/Rome',
      weekdays: [1, 2, 3, 4, 5],
      slots: ['09:00'],
    },
    paused: false,
  };
  const save = async (next: ReminderSettings, reply: string) => {
    const result = await store.write(ownerId, stored?.version ?? null, next, commandId);
    if (result === 'conflict')
      return 'Le impostazioni sono cambiate nello stesso momento. Riprova il comando.';
    return reply;
  };
  if (['anteprima', 'preview'].includes(action)) {
    let policy = settings.policy;
    if (parts.length) {
      const [zone, dayText, slotText, ...extra] = parts;
      const weekdays = dayText && parseDays(dayText);
      const slots = slotText && parseSlots(slotText);
      if (extra.length || !zone || !validZone(zone) || !weekdays || !slots)
        return 'Formato: /promemoria anteprima <fuso IANA> <giorni> <orari>.';
      policy = { owner: ownerId, timeZone: zone, weekdays, slots };
    } else if (!stored) return `I promemoria non sono ancora configurati. ${help()}`;
    const override = settings.todayOverride;
    const todayLabel =
      override?.localDate === today(new Date(sentAt), policy.timeZone)
        ? override.slots.length
          ? ` Oggi: ${override.slots.join(', ')}.`
          : ' Oggi: nessun promemoria.'
        : '';
    const deferred = settings.deferreds ?? (settings.deferred ? [settings.deferred] : []);
    const hypothetical = parts.length > 0;
    const list = upcoming(
      policy,
      new Date(sentAt),
      7,
      hypothetical
        ? {}
        : {
            paused: settings.paused,
            todayOverride: override,
          },
    );
    const entries = list.map((item) => {
      const zone = new Intl.DateTimeFormat('it', {
        timeZone: policy.timeZone,
        timeZoneName: 'short',
      })
        .formatToParts(item.instant)
        .find((part) => part.type === 'timeZoneName')?.value;
      return {
        instant: item.instant,
        text: `${item.date} ${item.slot} (${zone ?? policy.timeZone})`,
      };
    });
    if (!hypothetical && !settings.paused) {
      const futureDeferred = await Promise.all(
        deferred.map(async (d) => ({
          d,
          claimed: await store.hasClaim(ownerId, d.occurrence.id, d.generation),
        })),
      );
      for (const { d, claimed } of futureDeferred) {
        const due = Date.parse(d.dueAt);
        if (claimed || !Number.isFinite(due) || due <= sentAt) continue;
        const instant = new Date(due);
        const local = new Intl.DateTimeFormat('en-CA', {
          timeZone: policy.timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(instant);
        const value = (type: Intl.DateTimeFormatPartTypes) => local.find((p) => p.type === type)?.value ?? '';
        entries.push({
          instant,
          text: `${value('year')}-${value('month')}-${value('day')} ${value('hour')}:${value('minute')} (rimandato)`,
        });
      }
    }
    const shown = entries
      .sort((a, b) => a.instant.getTime() - b.instant.getTime())
      .slice(0, 5)
      .map((x) => x.text)
      .join('; ');
    return `Anteprima ${hypothetical ? 'proposta' : settings.paused ? 'in pausa' : 'attiva'}: ${policy.weekdays.map((d) => ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'][d]).join(', ')} alle ${policy.slots.join(', ')} (${policy.timeZone}). Prossimi: ${shown || 'nessuna occorrenza nei prossimi giorni'}.${todayLabel}`;
  }
  if (['configura', 'imposta'].includes(action)) {
    const [zone, dayText, slotText, ...extra] = parts;
    const weekdays = dayText && parseDays(dayText);
    const slots = slotText && parseSlots(slotText);
    if (extra.length || !zone || !validZone(zone) || !weekdays || !slots)
      return 'Formato: /promemoria configura <fuso IANA> <giorni> <orari>. Esempio: /promemoria configura Europe/Rome lun,mer,ven 09:00,18:00.';
    return save(
      { ...settings, policy: { owner: ownerId, timeZone: zone, weekdays, slots } },
      `Fatto: ${weekdays.map((d) => ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'][d]).join(', ')} alle ${slots.join(', ')} (${zone}).`,
    );
  }
  if (!stored) return `Configura prima i promemoria. ${help()}`;
  if (['pausa', 'ferma'].includes(action))
    return save(
      { ...settings, paused: true },
      'Promemoria in pausa. Puoi riattivarli con /promemoria riprendi.',
    );
  if (['riprendi', 'attiva'].includes(action))
    return save({ ...settings, paused: false }, 'Promemoria riattivati.');
  if (action === 'oggi') {
    const value = parts[0]?.toLocaleLowerCase('it');
    if (parts.length !== 1) return 'Formato: /promemoria oggi <orari> oppure /promemoria oggi rimuovi.';
    if (value === 'rimuovi')
      return save(
        {
          ...settings,
          todayOverride: { localDate: today(new Date(sentAt), settings.policy.timeZone), slots: [] },
        },
        'Tolti i promemoria di oggi.',
      );
    if (value === 'default')
      return save({ ...settings, todayOverride: undefined }, 'Per oggi valgono di nuovo gli orari abituali.');
    const slots = value && parseSlots(value);
    if (!slots)
      return 'Indica gli orari di oggi in formato HH:mm separati da virgola, oppure scrivi “rimuovi”.';
    return save(
      { ...settings, todayOverride: { localDate: today(new Date(sentAt), settings.policy.timeZone), slots } },
      `Oggi ti ricorderò alle ${slots.join(', ')}.`,
    );
  }
  if (['rimanda', 'snooze'].includes(action)) {
    const firstIsId = parts[0] !== undefined && !/^\d+$/u.test(parts[0]);
    const minutes = parts[0] === undefined || firstIsId ? 10 : Number(parts[0]);
    const occurrenceId = firstIsId ? parts[0] : parts[1];
    if (
      parts.length > 2 ||
      (firstIsId && parts.length > 1) ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 1440
    )
      return 'Formato: /promemoria rimanda [minuti, da 1 a 1440] [ID].';
    const last = await store.lastSent(ownerId, occurrenceId);
    if (!last) return 'Non trovo un promemoria appena consegnato da rimandare.';
    const dueAt = new Date(Math.ceil((sentAt + minutes * 60_000) / 60_000) * 60_000).toISOString();
    const deferreds = settings.deferreds ?? (settings.deferred ? [settings.deferred] : []);
    const generation =
      Math.max(
        last.generation,
        ...deferreds
          .filter((item) => item.occurrence.id === last.occurrence.id)
          .map((item) => item.generation),
      ) + 1;
    const next = {
      ...settings,
      deferreds: [
        ...deferreds.filter((item) => item.occurrence.id !== last.occurrence.id),
        { occurrence: last.occurrence, dueAt, generation },
      ],
    };
    const answer = await save(
      next,
      `Va bene, te lo ricorderò tra ${minutes} minuti. ID: ${last.occurrence.id}.`,
    );
    return answer;
  }
  return help();
}
