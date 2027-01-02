import type { MyLiveSession } from '@remix/types/api';
import { buttonClass, EmptyState, StatusBadge } from '@remix/ui';
import { Lock, Video } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { endMs, minutesIn, startMs, startsInMinutes } from '@/lib/my-live';
import { monthDate } from '@/lib/people';
import { PORTAL_PATHS } from '@/lib/paths';
import { JoinClass } from './join-class';

/**
 * LIV-04 — Student Live 5a (phone) and 5c (desktop): what is on now, today, the weeks ahead and
 * what is over. What a student may do comes from `state` alone. No link is ever on this page.
 * Recordings (LIV-08) are not built, so "past" lists the classes themselves.
 */

const TIME = { hour: 'numeric', minute: '2-digit' } as const;
const DAY = { weekday: 'short', day: 'numeric', month: 'short' } as const;

type Section = 'today' | 'upcoming' | 'past';

export function LiveBoard({
  joinName,
  today,
  upcoming,
  past,
  now,
}: {
  joinName: string;
  today: readonly MyLiveSession[];
  upcoming: readonly MyLiveSession[];
  past: readonly MyLiveSession[];
  /** The server's clock. */
  now: number;
}) {
  const t = useTranslations('studentLive');
  const open = today.filter((item) => item.state === 'open');
  const rest = today.filter((item) => item.state !== 'open');

  if (today.length + upcoming.length + past.length === 0) {
    return (
      <EmptyState
        className="rounded-lg border border-line bg-surface"
        icon={<Video />}
        title={t('emptyTitle')}
        description={t('emptyBody')}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {open.map((item) => (
        <Hero key={item.id} item={item} joinName={joinName} now={now} />
      ))}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-5">
        <div className="flex min-w-0 flex-col gap-6">
          {/* With everything of today on the card above, "no classes today" would be wrong. */}
          {rest.length > 0 || open.length === 0 ? (
            <List section="today" items={rest} now={now} />
          ) : null}
          <List section="upcoming" items={upcoming} now={now} />
        </div>
        <List section="past" items={past} now={now} />
      </div>
    </div>
  );
}

function useClassTime() {
  const format = useFormatter();
  return (item: MyLiveSession) =>
    format.dateTimeRange(new Date(startMs(item)), new Date(endMs(item)), TIME);
}

function Hero({ item, joinName, now }: { item: MyLiveSession; joinName: string; now: number }) {
  const t = useTranslations('studentLive.hero');
  const time = useClassTime();
  const gone = minutesIn(item, now);
  const until = startsInMinutes(item, now);
  const line = [
    item.teacherName,
    time(item),
    item.inside === null ? null : t('joined', { count: item.inside }),
  ].filter(Boolean);
  return (
    <section
      aria-labelledby={`live-${item.id}`}
      className="flex flex-col gap-4 rounded-card bg-night p-5 text-white lg:flex-row lg:items-center lg:gap-6 lg:p-6"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="m-0 flex items-center gap-2 text-xs font-semibold tracking-[0.04em] uppercase">
          <span aria-hidden className="size-2 flex-none rounded-full bg-danger" />
          {gone === null ? t('startsIn', { minutes: until ?? 1 }) : t('liveNow', { minutes: gone })}
        </p>
        <h2 id={`live-${item.id}`} className="m-0 text-[22px] leading-7 font-semibold break-words">
          {item.className}
        </h2>
        <p className="m-0 text-night-muted">
          {line.join(' · ')}
          <span className="hidden lg:inline"> · {t('joinAs', { name: joinName })}</span>
        </p>
      </div>
      <JoinClass sessionId={item.id} className={item.className} joinName={joinName} />
    </section>
  );
}

function List({
  section,
  items,
  now,
}: {
  section: Section;
  items: readonly MyLiveSession[];
  now: number;
}) {
  const t = useTranslations('studentLive');
  const id = `live-${section}-heading`;
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1">
      <h2 id={id} className="m-0 flex min-h-11 items-center text-base font-semibold">
        {t(section)}
      </h2>
      {items.length === 0 ? (
        <p className="m-0 rounded-lg border border-line bg-surface px-4 py-4 text-muted">
          {t(`${section}Empty`)}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0 lg:gap-0 lg:overflow-hidden lg:rounded-lg lg:border lg:border-line lg:bg-surface">
          {items.map((item) => (
            <Row key={item.id} item={item} section={section} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ item, section, now }: { item: MyLiveSession; section: Section; now: number }) {
  const t = useTranslations('studentLive');
  const format = useFormatter();
  const time = useClassTime();
  const start = new Date(startMs(item));
  const hall = item.hallName ?? t('place.hall');
  // The API lists a class without a Zoom meeting only when it is a hall class.
  const place =
    item.state === 'hall' || item.place === 'hall'
      ? t('place.hallOnly', { hall })
      : item.place === 'hybrid'
        ? t('place.hallAndZoom', { hall })
        : t('place.zoom');
  const when =
    section === 'today'
      ? t('todayTime', { time: time(item), place })
      : t('dayTime', {
          day: format.dateTime(start, DAY),
          time: format.dateTime(start, TIME),
          place,
        });
  // The past list sits in a narrow column, so its rows never spread sideways.
  const wide = section !== 'past';
  const action = <Action item={item} section={section} />;

  return (
    <li
      className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 rounded-lg border border-line bg-surface p-4 lg:rounded-none lg:border-0 lg:border-b lg:border-line-soft lg:px-[18px] lg:py-3.5 lg:last:border-b-0 ${
        wide ? 'lg:grid-cols-[minmax(0,1fr)_auto_240px] lg:items-center lg:gap-4' : ''
      }`}
    >
      <div className="flex min-w-0 flex-col">
        <h3 className="m-0 text-[17px] leading-[22px] font-semibold break-words lg:text-base">
          {item.className}
        </h3>
        <p className="m-0 text-sm text-muted">{when}</p>
        {item.state === 'cancelled' && item.cancelReason ? (
          <p className="m-0 mt-1 text-sm break-words text-ink-2">
            {t('reason', { reason: item.cancelReason })}
          </p>
        ) : null}
      </div>
      <Status item={item} now={now} />
      {wide ? (
        <div className="col-span-2 flex flex-col empty:hidden lg:col-span-1 lg:items-end lg:text-right lg:empty:flex">
          {action}
        </div>
      ) : null}
    </li>
  );
}

function Status({ item, now }: { item: MyLiveSession; now: number }) {
  const t = useTranslations('studentLive.status');
  switch (item.state) {
    case 'not_paid':
      return (
        <StatusBadge tone="danger" icon={<Lock size={12} />}>
          {t('notPaid')}
        </StatusBadge>
      );
    case 'upcoming': {
      const minutes = startsInMinutes(item, now);
      return (
        <StatusBadge tone="info">
          {minutes === null ? t('scheduled') : t('startsIn', { minutes })}
        </StatusBadge>
      );
    }
    case 'cancelled':
      return <StatusBadge tone="danger">{t('cancelled')}</StatusBadge>;
    case 'hall':
      return (
        <StatusBadge tone="neutral" appearance="outline">
          {t('inHall')}
        </StatusBadge>
      );
    // `open` is shown on the card above; in any other list it can only be over.
    default:
      return <StatusBadge tone="neutral">{t('ended')}</StatusBadge>;
  }
}

/** The one thing to do about a class that is not open, or why there is nothing to do. */
function Action({ item, section }: { item: MyLiveSession; section: Section }) {
  const t = useTranslations('studentLive');
  const format = useFormatter();
  switch (item.state) {
    case 'not_paid':
      return (
        // A full load: the Pay page has its own security policy.
        <a
          href={PORTAL_PATHS.pay}
          className={buttonClass({
            size: 'lg',
            className: 'h-auto min-h-12 py-2 text-center whitespace-normal lg:min-h-11',
          })}
        >
          {t('payToJoin', { month: format.dateTime(monthDate(item.month), { month: 'long' }) })}
        </a>
      );
    case 'upcoming': {
      const words = t('joinOpens', {
        time: format.dateTime(new Date(item.joinOpensAt), TIME),
      });
      return section === 'today' ? (
        <button
          type="button"
          disabled
          className="min-h-12 w-full rounded-lg border-0 bg-line-soft px-4 font-semibold text-muted lg:min-h-11 lg:w-auto"
        >
          {words}
        </button>
      ) : (
        <p className="m-0 text-sm text-muted">{words}</p>
      );
    }
    case 'hall':
      return <p className="m-0 text-sm text-muted">{t('noZoomHall')}</p>;
    default:
      return null;
  }
}
