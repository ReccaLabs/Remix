'use client';

import { Button, DataTable, EmptyState, type DataTableColumn } from '@remix/ui';
import type { Lesson } from '@remix/types/api';
import { ChevronRight, FileText, Paperclip, PlayCircle, Plus, SquarePlay } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from '@/components/people/dialog';
import { hasViews, isWorking } from '@/lib/lessons';
import { monthDate } from '@/lib/people';
import { LessonCreate, type ClassChoice } from './lesson-create';
import { LessonEditor } from './lesson-editor';
import { LessonStatusBadge } from './lesson-status';

const LOOK_AGAIN_MS = 30_000;
const SOURCE_ICON = { video: PlayCircle, youtube: SquarePlay, pdf: FileText } as const;

/**
 * The lessons (9a table, 9d phone cards) with the add (9b/9c/9e) and edit panels over them.
 * While the server still works on a lesson, the list looks again by itself.
 */
export function LessonsPanel({
  heading,
  toolbar,
  items,
  filtered,
  classes,
  classId,
  month,
  canWrite,
}: {
  /** The page title and the filters, rendered by the page. */
  heading: ReactNode;
  toolbar: ReactNode;
  items: readonly Lesson[];
  filtered: boolean;
  /** Classes a new lesson can go into. */
  classes: readonly ClassChoice[];
  /** The class of the current filter, already chosen in a new lesson. */
  classId?: string;
  /** This month in Colombo, `YYYY-MM-01`. */
  month: string;
  canWrite: boolean;
}) {
  const t = useTranslations('lessons');
  const format = useFormatter();
  const router = useRouter();
  const [open, setOpen] = useState<'new' | { id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const edited = open && open !== 'new' ? items.find((l) => l.id === open.id) : undefined;
  const close = () => setOpen(null);

  const working = items.some(isWorking);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [working, router]);

  const classMonth = (l: Lesson) =>
    t('classMonth', {
      className: l.className,
      month: format.dateTime(monthDate(l.month), {
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Colombo',
      }),
    });
  const release = (l: Lesson) =>
    format.dateTime(new Date(l.releaseAt), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'Asia/Colombo',
    });
  const source = (l: Lesson) => {
    const Icon = SOURCE_ICON[l.source];
    return (
      <span className="inline-flex items-center gap-1.5">
        <Icon aria-hidden size={16} className="text-muted flex-none" />
        {t(`source.${l.source}`)}
        {l.tute && l.source !== 'pdf' ? (
          <>
            <Paperclip aria-hidden size={14} className="text-muted flex-none" />
            <span className="sr-only">{t('withTute')}</span>
          </>
        ) : null}
      </span>
    );
  };

  const columns: DataTableColumn<Lesson>[] = [
    {
      id: 'title',
      header: t('columns.title'),
      rowHeader: true,
      wrap: true,
      className: 'min-w-52',
      cell: (l) => l.title,
    },
    { id: 'class', header: t('columns.class'), cell: classMonth },
    { id: 'source', header: t('columns.source'), cell: source },
    { id: 'access', header: t('columns.access'), cell: (l) => t(`access.${l.access}`) },
    {
      id: 'views',
      header: t('columns.views'),
      align: 'end',
      // Different students who started it (LES-09). A lesson nobody can open yet has no number.
      cell: (l) =>
        hasViews(l) ? (
          format.number(l.views)
        ) : (
          <>
            <span aria-hidden>—</span>
            <span className="sr-only">{t('viewsPending')}</span>
          </>
        ),
    },
    {
      id: 'status',
      header: t('columns.status'),
      cell: (l) => <LessonStatusBadge status={l.status} />,
    },
    { id: 'release', header: t('columns.release'), cell: release },
  ];

  const add =
    canWrite && classes.length > 0 ? (
      <Button onClick={() => setOpen('new')}>
        <Plus aria-hidden size={18} />
        {t('add')}
      </Button>
    ) : null;
  const text =
    filtered || !canWrite || classes.length > 0 ? (filtered ? 'emptyFiltered' : 'empty') : 'noClasses';
  const empty = (
    <EmptyState
      size="compact"
      icon={<PlayCircle />}
      title={t(`${text}.title`)}
      description={t(`${text}.body`)}
    />
  );

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        {heading}
        {add}
      </div>
      {toolbar}
      <div className="bg-surface border-line hidden overflow-hidden rounded-lg border lg:block">
        <DataTable
          caption={t('tableCaption')}
          columns={columns}
          rows={items}
          rowKey={(l) => l.id}
          onRowActivate={canWrite ? (l) => setOpen({ id: l.id }) : undefined}
          empty={empty}
        />
      </div>
      <div className="lg:hidden">
        {items.length === 0 ? (
          <div className="bg-surface border-line rounded-lg border">{empty}</div>
        ) : (
          <ul
            aria-label={t('tableCaption')}
            className="m-0 flex list-none flex-col gap-2.5 p-0"
          >
            {items.map((l) => {
              const card = (
                <>
                  <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <span className="break-words font-semibold">{l.title}</span>
                    <span className="text-muted text-sm">
                      {classMonth(l)} · {release(l)}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      {source(l)}
                      <LessonStatusBadge status={l.status} />
                      {hasViews(l) ? (
                        <span className="text-muted">{t('viewsCount', { count: l.views })}</span>
                      ) : null}
                    </span>
                  </span>
                  {canWrite ? (
                    <ChevronRight aria-hidden size={18} className="text-muted flex-none" />
                  ) : null}
                </>
              );
              const box =
                'bg-surface border-line flex w-full items-center gap-3 rounded-lg border p-4 text-left';
              return (
                <li key={l.id}>
                  {canWrite ? (
                    <button
                      type="button"
                      onClick={() => setOpen({ id: l.id })}
                      className={`${box} hover:border-brand cursor-pointer`}
                    >
                      {card}
                    </button>
                  ) : (
                    <div className={box}>{card}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Dialog
        variant="drawer"
        open={open === 'new'}
        title={t('form.title')}
        busy={busy}
        onClose={close}
      >
        <LessonCreate
          classes={classes}
          classId={classId}
          month={month}
          onBusy={setBusy}
          onClose={close}
        />
      </Dialog>
      <Dialog
        variant="drawer"
        open={Boolean(edited)}
        title={t('edit.title')}
        busy={busy}
        onClose={close}
      >
        {edited ? (
          <LessonEditor
            key={edited.id}
            lesson={edited}
            month={month}
            onBusy={setBusy}
            onClose={close}
          />
        ) : null}
      </Dialog>
    </>
  );
}
