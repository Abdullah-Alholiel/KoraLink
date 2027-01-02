/**
 * P2-8 (run #24): shared catalog for web-push title/body text, per subscriber
 * locale. The backend composes pushes with a semantic key + template vars;
 * sendPushToUsers renders per-subscription using push_subscriptions.locale
 * (P1-5). Locale fallback matches notifications.service.ts: 'ar' → Arabic,
 * anything else → English (never throws on unknown values).
 *
 * Out of scope (deliberate): DM / match-chat message pushes stay locale-neutral
 * (sender name + raw message text — nothing to translate).
 *
 * Single source of truth — no messages/*.json involvement, so the PWA i18n
 * leaf-key parity stays untouched.
 */

export type PushLocale = 'en' | 'ar';

export type PushKey =
  | 'match_starting_soon'
  | 'match_starting_24h'
  | 'players_needed'
  | 'players_needed_renudge'
  | 'match_cancelled'
  | 'match_rescheduled'
  | 'player_removed'
  | 'pom_decided'
  | 'report_resolved'
  | 'report_dismissed'
  | 'waitlist_promoted'
  | 'waitlist_closed'
  // Run #200 (P2-347): a paid backfill skip removes an underfunded head from
  // the queue — the player MUST be told (silent eviction was PR-Agent r2's
  // IMPORTANT on PR #238).
  | 'waitlist_removed'
  // ── Partner money flows (P1-67, run #141): settlement paid → venue owner ──
  | 'payout_paid'
  // ── Player money flows (P2-193, run #155): wallet credits get a voice ──
  | 'refund_credited'
  | 'payout_released'
  // P1-81 (run #310): a card top-up landing is a money event — it gets the
  // same voice as the refund/payout pushes (title generic, amount via the
  // shared Intl SAR formatter).
  | 'topup_credited'
  // Run #225 (D-20261115-04): host late-cancel (<12h) forfeits the pitch cost.
  | 'pitch_forfeit'
  // P2-537 (run #310): a new follower — social push parity (previously
  // feed-only; the bell row existed but nothing reached the lock screen).
  | 'followed'
  // P2-254 (run #237): post-match invite to rate the venue (booking-verified
  // reviews, P1-55). Title interpolates the venue name.
  | 'venue_review_prompt';

/**
 * Template vars. All stringly/loosely typed on purpose: push text interpolates
 * plain values into short strings. `kickoffISO` must be a full ISO timestamp —
 * the catalog formats it per-locale on the Asia/Riyadh wall clock.
 */
export type PushVars = {
  /** Match title, embedded as-is inside quotes in both locales. */
  title?: string;
  /** Missing-player count for nudge pushes. */
  needed?: number;
  /** POTM winner display name. */
  winnerName?: string;
  /** ISO timestamp of kickoff (match_starting_soon / match_starting_24h). */
  kickoffISO?: string;
  /** ISO timestamp of kickoff (match_starting_24h only) — rendered as the
   *  Riyadh-local DATE (day-ahead reminders lead with the date, not the time). */
  kickoffDateISO?: string;
  /** New queue position (waitlist_promoted only). */
  position?: number;
  /** Venue display name (payout_paid + venue_review_prompt) — embedded as-is. */
  venueName?: string;
  /** Display name of the player who followed you (followed only, P2-537). */
  followerName?: string;
  /** Exact 2dp SAR amount string, e.g. "3150.00". Rendered through
   *  Intl.NumberFormat per locale (ar → Arabic-Indic digits + ر.س). Used by
   *  payout_paid (P1-67), refund_credited + payout_released (P2-193). */
  amount?: string;
};

// P2-254: a title may interpolate vars (venue_review_prompt) — static strings
// stay the common case.
type Entry = { title: string | ((v: PushVars) => string); body: (v: PushVars) => string };

function parseIso(iso: string | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Run #74 (P2-100) hardening: the kickoff formatters are TOTAL — a missing or
 * unparseable timestamp renders the visibly-broken marker instead of throwing
 * from Intl.format (a `new Date('--:--')` RangeError used to escape
 * renderPushText, violating its "never throws" contract — the marker it was
 * meant to show was unreachable). Kick-off is ALWAYS known on the reminder
 * paths (matches.service.ts builds it from scheduled_at), so a missing value
 * can only mean a data bug — show the broken marker, never "now".
 */
function kickoffTime(iso: string | undefined, locale: 'en-GB' | 'ar-SA'): string {
  const d = parseIso(iso);
  if (!d) return '--:--';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Riyadh',
    hour12: false,
  }).format(d);
}

/**
 * Riyadh-local long date (e.g. "Saturday 26 September 2026" / the ar-SA
 * equivalent with Arabic month names + Arabic-Indic numerals) for the
 * day-ahead reminder (P2-100). Total: missing/unparseable input renders the
 * marker, never fabricates today's date.
 */
function kickoffDate(iso: string | undefined, locale: 'en-GB' | 'ar-SA'): string {
  const d = parseIso(iso);
  if (!d) return '--';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'long',
    timeZone: 'Asia/Riyadh',
  }).format(d);
}

/**
 * P1-67 (run #141): render an exact 2dp SAR amount string per push locale —
 * en → "SAR 3,150.00", ar → Arabic-Indic digits + "ر.س". TOTAL (never throws):
 * a MISSING amount renders the localized zero datum "0.00" (pay() always
 * passes `s.amount::text`, so this can only fire from a data bug — a payout
 * push without a number is meaningless); a PROVIDED-but-unparseable value
 * renders the raw string as-is (display-only passthrough — this formatter
 * NEVER does money math and must not silently re-quantize).
 */
function payoutAmount(amount: string | undefined, locale: 'en-GB' | 'ar-SA'): string {
  if (!amount) return '0.00';
  const n = Number(amount);
  if (!Number.isFinite(n)) return amount;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'SAR',
    currencyDisplay: 'narrowSymbol',
  }).format(n);
}

const CATALOG: Record<PushKey, Record<PushLocale, Entry>> = {
  match_starting_soon: {
    en: {
      title: '⏰ Match starting soon',
      body: (v) =>
        `"${v.title ?? ''}" kicks off at ${kickoffTime(v.kickoffISO, 'en-GB')} — see you there!`,
    },
    ar: {
      title: '⏰ المباراة تبدأ قريبًا',
      body: (v) =>
        `"${v.title ?? ''}" تبدأ الساعة ${kickoffTime(v.kickoffISO, 'ar-SA')} — نراك هناك!`,
    },
  },
  // P2-100 (run #74): day-ahead leg of the reminder ladder. Leads with the
  // Riyadh-local DATE; the time rides along so the user sees both. Distinct
  // tag (type:matchId) from match_starting_soon — neither replaces the other.
  match_starting_24h: {
    en: {
      title: '📅 Match tomorrow',
      body: (v) =>
        `"${v.title ?? ''}" kicks off tomorrow, ${kickoffDate(v.kickoffDateISO, 'en-GB')} at ${kickoffTime(v.kickoffISO, 'en-GB')}.`,
    },
    ar: {
      title: '📅 مباراتك غدًا',
      body: (v) =>
        `"${v.title ?? ''}" تنطلق غدًا ${kickoffDate(v.kickoffDateISO, 'ar-SA')} الساعة ${kickoffTime(v.kickoffISO, 'ar-SA')}.`,
    },
  },
  players_needed: {
    en: {
      title: '📣 Players needed',
      body: (v) =>
        `"${v.title ?? ''}" still needs ${v.needed ?? 0} more player${
          v.needed === 1 ? '' : 's'
        } — invite them before kick-off.`,
    },
    ar: {
      title: '📣 لاعبون مطلوبون',
      body: (v) =>
        `لا يزال "${v.title ?? ''}" يحتاج ${v.needed ?? 0} ${
          v.needed === 1 ? 'لاعب إضافي' : 'لاعبين إضافيين'
        } — ادعُهم قبل انطلاق المباراة.`,
    },
  },
  players_needed_renudge: {
    en: {
      title: '📣 Players needed',
      body: (v) =>
        `"${v.title ?? 'Your match'}" dropped to ${v.needed ?? 0} below the minimum after a withdrawal — invite more players.`,
    },
    ar: {
      title: '📣 لاعبون مطلوبون',
      body: (v) =>
        `انخفض "${v.title ?? 'مباراتك'}" إلى ${v.needed ?? 0} عن الحد الأدنى بعد انسحاب لاعب — ادعُ المزيد من اللاعبين.`,
    },
  },
  match_cancelled: {
    en: {
      title: '🚫 Match cancelled',
      body: (v) =>
        `"${v.title ?? ''}" was cancelled — the minimum number of players wasn't reached.`,
    },
    ar: {
      title: '🚫 تم إلغاء المباراة',
      body: (v) => `تم إلغاء "${v.title ?? ''}" — لم يتحقق الحد الأدنى من عدد اللاعبين.`,
    },
  },
  match_rescheduled: {
    en: {
      title: '🕒 Match rescheduled',
      body: (v) =>
        `The host moved "${v.title ?? ''}" to a new time. Check the match for details.`,
    },
    ar: {
      title: '🕒 تم تغيير موعد المباراة',
      body: (v) =>
        `غيّر صاحب المباراة موعد "${v.title ?? ''}" إلى وقت جديد. راجع المباراة للتفاصيل.`,
    },
  },
  player_removed: {
    en: {
      title: '⚠️ Removed from match',
      body: (v) => `The host removed you from "${v.title ?? ''}".`,
    },
    ar: {
      title: '⚠️ تمت إزالتك من المباراة',
      body: (v) => `قام صاحب المباراة بإزالتك من "${v.title ?? ''}".`,
    },
  },
  pom_decided: {
    en: {
      title: '🏆 Player of the Match',
      body: (v) => `${v.winnerName ?? ''} was voted Player of the Match!`,
    },
    ar: {
      title: '🏆 أفضل لاعب في المباراة',
      body: (v) => `تم اختيار ${v.winnerName ?? ''} كأفضل لاعب في المباراة!`,
    },
  },
  report_resolved: {
    en: {
      title: 'Report update',
      body: () => 'Your report was resolved. Thank you for helping keep KoraLink safe.',
    },
    ar: {
      title: 'تحديث البلاغ',
      body: () => 'تم حل بلاغك. شكرًا لمساعدتك في الحفاظ على سلامة كورا لينك.',
    },
  },
  report_dismissed: {
    en: {
      title: 'Report update',
      body: () => 'Your report was reviewed and dismissed.',
    },
    ar: {
      title: 'تحديث البلاغ',
      body: () => 'تمت مراجعة بلاغك واعتُبر غير مؤسس.',
    },
  },
  waitlist_promoted: {
    en: {
      title: '🎉 You’re in!',
      body: (v) =>
        v.amount != null
          ? `A spot opened up in "${v.title ?? 'your match'}" — you’ve been moved off the waitlist and into the game. ${payoutAmount(v.amount, 'en-GB')} was charged to your wallet.`
          : `A spot opened up in "${v.title ?? 'your match'}" — you’ve been moved off the waitlist and into the game.`,
    },
    ar: {
      title: '🎉 مبروك، أنت داخل!',
      body: (v) =>
        v.amount != null
          ? `انفتح مكان في "${v.title ?? 'مباراتك'}" — تم نقلك من قائمة الانتظار إلى المباراة. تم خصم ${payoutAmount(v.amount, 'ar-SA')} من محفظتك.`
          : `انفتح مكان في "${v.title ?? 'مباراتك'}" — تم نقلك من قائمة الانتظار إلى المباراة.`,
    },
  },
  waitlist_removed: {
    en: {
      title: '⏳ You left the waitlist',
      body: (v) =>
        `You were removed from the waitlist for "${v.title ?? 'a match'}" — the join fee is more than your current wallet balance. Top up and join again to claim a spot.`,
    },
    ar: {
      title: '⏳ خرجت من قائمة الانتظار',
      body: (v) =>
        `تم إزالتك من قائمة الانتظار لمباراة "${v.title ?? 'غير محددة'}" — رسوم المشاركة أكبر من رصيد محفظتك الحالي. اشحن محفظتك وسجّل مرة أخرى لحجز مكانك.`,
    },
  },
  waitlist_closed: {
    en: {
      title: 'Waitlist update',
      body: (v) =>
        `"${v.title ?? 'The match'}" ended before a spot opened up. Better luck next game!`,
    },
    ar: {
      title: 'تحديث قائمة الانتظار',
      body: (v) =>
        `انتهت "${v.title ?? 'المباراة'}" قبل أن يفضي مكان. حظًا أوفر في المباراة القادمة!`,
    },
  },
  // P1-67 (run #141): settlement marked paid → venue owner. Money-specifics in
  // the body (venue + per-locale amount); title stays generic so the lock
  // screen never truncates the part that matters.
  payout_paid: {
    en: {
      title: '💸 Payout sent',
      body: (v) =>
        `${v.venueName ?? 'Your venue'}: your payout of ${payoutAmount(v.amount, 'en-GB')} has been sent by KoraLink.`,
    },
    ar: {
      title: '💸 تم إرسال الدفعة',
      body: (v) =>
        `${v.venueName ?? 'ملعبك'}: تم إرسال دفعتك بقيمة ${payoutAmount(v.amount, 'ar-SA')} من كورا لينك.`,
    },
  },
  // P2-193 (run #155): wallet credits get a voice. Copy is deliberately NEUTRAL
  // about WHY the money came back (cancel / auto-cancel / leave-refund /
  // backfill / host-removal all share one body) — the match deep-link carries
  // the context. Amount renders through the same per-locale Intl SAR formatter
  // as payout_paid (one source of truth for money copy).
  refund_credited: {
    en: {
      title: '💸 Money returned',
      body: (v) =>
        `${payoutAmount(v.amount, 'en-GB')} was refunded to your wallet — see "${v.title ?? 'your match'}".`,
    },
    ar: {
      title: '💸 تم إرجاع المبلغ',
      body: (v) =>
        `تم إرجاع ${payoutAmount(v.amount, 'ar-SA')} إلى محفظتك — راجع "${v.title ?? 'مباراتك'}".`,
    },
  },
  // P1-81 (run #310): the credit side of the SAME money-voice rule — a card
  // top-up landing was previously silent (the ledger row showed in wallet
  // history, but nothing told the player the money ARRIVED). Title generic
  // (lock-screen truncation), body via the shared Intl SAR formatter.
  topup_credited: {
    en: {
      title: '💸 Wallet topped up',
      body: (v) => `${payoutAmount(v.amount, 'en-GB')} was added to your wallet.`,
    },
    ar: {
      title: '💸 تم شحن المحفظة',
      body: (v) => `تم إضافة ${payoutAmount(v.amount, 'ar-SA')} إلى محفظتك.`,
    },
  },
  // Host side of the same rule (P2-193): a released player-host payout tells
  // the host the money landed — previously a log line only.
  payout_released: {
    en: {
      title: '💸 Payout released',
      body: (v) =>
        `Your payout of ${payoutAmount(v.amount, 'en-GB')} for "${v.title ?? 'your match'}" is in your wallet.`,
    },
    ar: {
      title: '💸 تم صرف المستحقات',
      body: (v) =>
        `تم إيداع مستحقاتك بقيمة ${payoutAmount(v.amount, 'ar-SA')} عن "${v.title ?? 'مباراتك'}" في محفظتك.`,
    },
  },
  // Run #225 (D-20261115-04): a host who cancels a paid koralink booking
  // within 12h of kick-off forfeits the pitch cost to the venue — no wallet
  // credit. The host must still hear WHY no refund arrived.
  pitch_forfeit: {
    en: {
      title: 'Pitch cost not refunded',
      body: (v) =>
        `"${v.title ?? 'your match'}" was cancelled less than 12 hours before kick-off, so the pitch cost of ${payoutAmount(v.amount, 'en-GB')} goes to the venue. Players were refunded in full.`,
    },
    ar: {
      title: 'لم يُسترد سعر الملعب',
      body: (v) =>
        `أُلغيت "${v.title ?? 'مباراتك'}" قبل أقل من 12 ساعة من موعدها، لذلك يذهب سعر الملعب ${payoutAmount(v.amount, 'ar-SA')} إلى الملعب. تم إرجاع المبالغ كاملة للاعبين.`,
    },
  },
  // P2-254 (run #237): completed paid match → invite roster to rate the venue.
  venue_review_prompt: {
    en: {
      title: (v) => `How was ${v.venueName ?? 'the venue'}?`,
      body: (v) =>
        `Rate your match at ${v.venueName ?? 'the venue'} and help other players.`,
    },
    ar: {
      title: (v) => `كيف كانت ${v.venueName ?? 'الملعب'}؟`,
      body: (v) => `قيّم ملعبك في ${v.venueName ?? 'الملعب'} وساعد اللاعبين الآخرين.`,
    },
  },
  // P2-537 (run #310): a new follower is a social event the followee should
  // hear about immediately — previously feed-only (the row rendered only if
  // they happened to open the app). The name is a proper noun (never
  // translated); the feed row + bell entry remain the in-app surface.
  // AR copy is gender-NEUTRAL (PR-Agent r2, run #310): the follower's gender
  // is unknown, so the Arabic uses the role-noun construction ("you have a
  // new follower") — never a verb/pronoun agreeing with an unknown gender.
  followed: {
    en: {
      title: (v) => `${v.followerName ?? 'Someone'} started following you`,
      body: () => 'Open the app to see their profile and follow back.',
    },
    ar: {
      title: (v) =>
        v.followerName ? `لديك متابع جديد: ${v.followerName}` : 'لديك متابع جديد',
      body: () => 'افتح التطبيق لعرض الملف الشخصي والرد على المتابعة.',
    },
  },
};

/** Mirror of the SW/controller locale fallback: only 'ar' localizes to Arabic. */
export function normalizePushLocale(raw: string | null | undefined): PushLocale {
  return raw === 'ar' ? 'ar' : 'en';
}

/** Render a push's user-facing text for one locale. Total: never throws. */
export function renderPushText(
  key: PushKey,
  vars: PushVars,
  locale: PushLocale,
): { title: string; body: string } {
  const entry = CATALOG[key][locale];
  const title = typeof entry.title === 'function' ? entry.title(vars) : entry.title;
  return { title, body: entry.body(vars) };
}
