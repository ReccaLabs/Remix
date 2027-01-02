import { LIVE_RANGES, type LiveRange, type LiveSession } from '@remix/types/api';
import { buttonClass, cn, DataTable, EmptyState, StatusBadge } from '@remix/ui';
import { Video } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { colomboDate } from '@/lib/classes';
import { liveHref, liveSessionHref, liveStatus } from '@/lib/live';

export async function LiveTabs({ range }: { range: LiveRange }) {
  const t = await getTranslations('live.ranges');
  return (
    <nav aria-label={t('label')} className="flex gap-1 border-b border-line">
      {LIVE_RANGES.map((r) => (
        <Link
          key={r}
          href={liveHref(r)}
          aria-current={r === range ? 'page' : undefined}
          className={cn(
            '-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium no-underline',
            r === range ? 'border-brand text-ink' : 'border-transparent text-muted hover:text-ink',
          )}
        >
          {t(r)}
        </Link>
      ))}
    </nav>
  );
}

export async function LiveStatusBadge({ item, now }: { item: LiveSession; now: Date }) {
  const t = await getTranslations('live.status');
  const status = liveStatus(item, now);
  return (
    <StatusBadge tone={status.tone}>
      {status.key === 'soon'
        ? t('soon', { minutes: status.minutes })
        : status.key === 'attended'
          ? t('attended', { count: status.count })
          : t(status.key)}
    </StatusBadge>
  );
}

/** 10b on wide screens (a table), 10e on phones (cards under Today and Later). */
export async function LiveList({
  items,
  range,
  now,
}: {
  items: LiveSession[];
  range: LiveRange;
  now: Date;
}) {
  const t = await getTranslations('live');
  const format = await getFormatter();
  if (items.length === 0)
    return (
      <EmptyState
        icon={<Video />}
        title={t(`empty.${range}.title`)}
        description={t(`empty.${range}.body`)}
      />
    );
  const day = (item: LiveSession) =>
    format.dateTime(new Date(item.startsAt), { weekday: 'short', day: 'numeric', month: 'short' });
  const time = (item: LiveSession) =>
    format.dateTime(new Date(item.startsAt), { hour: 'numeric', minute: '2-digit' });
  const today = colomboDate(now);
  const groups = [
    { key: 'today', items: items.filter((i) => colomboDate(new Date(i.startsAt)) === today) },
    { key: 'later', items: items.filter((i) => colomboDate(new Date(i.startsAt)) !== today) },
  ] as const;
  const meetingProblem = (item: LiveSession) =>
    item.state === 'scheduled' && (item.meeting === 'failed' || item.meeting === 'not_connected')
      ? item.meeting
      : null;

  return (
    <>
      <div className="hidden md:block">
        <DataTable
          caption={t('caption')}
          rows={items}
          rowKey={(item) => item.id}
          columns={[
            { id: 'day', header: t('columns.day'), cell: day },
            { id: 'time', header: t('columns.time'), cell: time },
            {
              id: 'class',
              header: t('columns.class'),
              rowHeader: true,
              wrap: true,
              cell: (item) => (
                <span className="flex flex-col">
                  <span>{item.className}</span>
                  {item.repeats ? (
                    <span className="text-[13px] font-normal text-muted">{t('weekly')}</span>
                  ) : null}
                </span>
              ),
            },
            { id: 'invited', header: t('columns.invited'), align: 'end', cell: (i) => i.invited },
            {
              id: 'status',
              header: t('columns.status'),
              cell: (item) => {
                const problem = meetingProblem(item);
                return (
                  <span className="flex flex-col items-start gap-1">
                    <LiveStatusBadge item={item} now={now} />
                    {problem ? (
                      <span className="text-[13px] text-muted">{t(`meeting.${problem}`)}</span>
                    ) : null}
                  </span>
                );
              },
            },
            {
              id: 'open',
              header: t('columns.open'),
              hideHeader: true,
              align: 'end',
              cell: (item) => (
                <Link
                  href={liveSessionHref(item.id)}
                  aria-label={t('openClass', { name: item.className, day: day(item) })}
                  className={buttonClass({ variant: 'secondary' })}
                >
                  {t('open')}
                </Link>
              ),
            },
          ]}
        />
      </div>
      <div className="flex flex-col gap-4 md:hidden">
        {groups.map((group) =>
          group.items.length === 0 ? null : (
            <section key={group.key} className="flex flex-col gap-2">
              <h2 className="m-0 text-xs font-semibold tracking-wide text-muted uppercase">
                {t(group.key)}
              </h2>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {group.items.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={liveSessionHref(item.id)}
                      className="flex min-h-11 flex-col gap-1 rounded-lg border border-line bg-surface p-3 text-ink no-underline"
                    >
                      <span className="text-sm text-muted">
                        {group.key === 'today' ? time(item) : `${day(item)} · ${time(item)}`}
                      </span>
                      <span className="font-semibold">{item.className}</span>
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm text-muted">
                          {t('invited', { count: item.invited })}
                        </span>
                        <LiveStatusBadge item={item} now={now} />
                      </span>
                      {meetingProblem(item) ? (
                        <span className="text-[13px] text-muted">
                          {t(`meeting.${meetingProblem(item)!}`)}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ),
        )}
      </div>
    </>
  );
}
