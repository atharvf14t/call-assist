'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import {
  DAY_KEYS,
  type AssistantConfig,
  type BusinessHours,
  type DayKey,
} from '@estate/shared/types';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Select,
  Switch,
  Textarea,
} from '@/components/ui/all';
import {
  previewPromptAction,
  saveAssistantConfigAction,
  updateOrganizationAction,
} from '@/app/actions';

const VOICES = [
  'marin',
  'cedar',
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
];
const DAY_LABEL: Record<DayKey, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

export function AssistantForm({
  cfg,
  hours: initialHours,
  canEdit,
  tz,
}: {
  cfg: AssistantConfig;
  hours: BusinessHours;
  canEdit: boolean;
  tz: string;
}) {
  const [c, setC] = React.useState(cfg);
  const [hours, setHours] = React.useState(initialHours);
  const [pending, start] = React.useTransition();
  const [preview, setPreview] = React.useState<{
    voice: string;
    backend: string;
    opening: string;
    version: string;
  } | null>(null);
  const [tab, setTab] = React.useState<'opening' | 'voice' | 'backend'>('opening');
  const up = <K extends keyof AssistantConfig>(k: K, v: AssistantConfig[K]) =>
    setC((p) => ({ ...p, [k]: v }));

  // live preview, debounced
  React.useEffect(() => {
    const t = setTimeout(async () => {
      const r = await previewPromptAction(c, hours);
      if (r.ok && r.data) setPreview(r.data);
    }, 350);
    return () => clearTimeout(t);
  }, [c, hours]);

  const save = () =>
    start(async () => {
      const { organization_id: _o, updated_at: _u, ...rest } = c;
      const [a, b] = await Promise.all([
        saveAssistantConfigAction(rest),
        updateOrganizationAction({ business_hours: hours }),
      ]);
      if (a.ok && b.ok) toast.success('Assistant updated');
      else toast.error((!a.ok && a.error) || (!b.ok && b.error) || 'Could not save');
    });

  const dis = !canEdit;
  const setWindow = (d: DayKey, i: number, k: 'start' | 'end', v: string) =>
    setHours((h) => ({ ...h, [d]: h[d].map((w, j) => (j === i ? { ...w, [k]: v } : w)) }));

  return (
    <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Greeting &amp; voice</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Greeting"
              hint="What the assistant says first, after the AI disclosure."
              className="sm:col-span-2"
            >
              <Textarea
                disabled={dis}
                rows={2}
                value={c.greeting}
                onChange={(e) => up('greeting', e.target.value)}
              />
            </Field>
            <Field label="Voice">
              <Select disabled={dis} value={c.voice} onChange={(e) => up('voice', e.target.value)}>
                {VOICES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
                {!VOICES.includes(c.voice) && <option value={c.voice}>{c.voice}</option>}
              </Select>
            </Field>
            <Field label="Tone">
              <Input
                disabled={dis}
                value={c.tone}
                onChange={(e) => up('tone', e.target.value)}
                placeholder="warm, relaxed, professional"
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Qualification questions</CardTitle>
            <CardDescription>
              Asked one at a time, in this order, skipping what the caller already told us.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {c.qualification_questions.map((q, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  disabled={dis}
                  value={q}
                  onChange={(e) =>
                    up(
                      'qualification_questions',
                      c.qualification_questions.map((x, j) => (j === i ? e.target.value : x)),
                    )
                  }
                  aria-label={`Question ${i + 1}`}
                />
                <Button
                  disabled={dis}
                  variant="ghost"
                  size="icon"
                  aria-label="Remove question"
                  onClick={() =>
                    up(
                      'qualification_questions',
                      c.qualification_questions.filter((_, j) => j !== i),
                    )
                  }
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button
              disabled={dis || c.qualification_questions.length >= 12}
              variant="outline"
              size="sm"
              onClick={() => up('qualification_questions', [...c.qualification_questions, ''])}
            >
              <Plus /> Add question
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>FAQs</CardTitle>
            <CardDescription>
              Answers the assistant may give beyond your listings, such as fees, process and service
              area.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {c.faqs.map((f, i) => (
              <div key={i} className="space-y-2 rounded-xl border p-3">
                <div className="flex gap-2">
                  <Input
                    disabled={dis}
                    value={f.question}
                    placeholder="Question"
                    onChange={(e) =>
                      up(
                        'faqs',
                        c.faqs.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)),
                      )
                    }
                  />
                  <Button
                    disabled={dis}
                    variant="ghost"
                    size="icon"
                    aria-label="Remove FAQ"
                    onClick={() =>
                      up(
                        'faqs',
                        c.faqs.filter((_, j) => j !== i),
                      )
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
                <Textarea
                  disabled={dis}
                  rows={2}
                  value={f.answer}
                  placeholder="Answer"
                  onChange={(e) =>
                    up(
                      'faqs',
                      c.faqs.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)),
                    )
                  }
                />
              </div>
            ))}
            <Button
              disabled={dis}
              variant="outline"
              size="sm"
              onClick={() => up('faqs', [...c.faqs, { question: '', answer: '' }])}
            >
              <Plus /> Add FAQ
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Business hours</CardTitle>
            <CardDescription>Timezone: {tz}. Leave a day empty to mark it closed.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {DAY_KEYS.map((d) => (
              <div key={d} className="flex flex-wrap items-center gap-2">
                <span className="w-24 text-sm font-medium">{DAY_LABEL[d]}</span>
                {hours[d].length === 0 && (
                  <span className="text-sm text-muted-foreground">Closed</span>
                )}
                {hours[d].map((w, i) => (
                  <span key={i} className="flex items-center gap-1.5">
                    <Input
                      disabled={dis}
                      type="time"
                      className="w-[120px]"
                      value={w.start}
                      onChange={(e) => setWindow(d, i, 'start', e.target.value)}
                      aria-label={`${DAY_LABEL[d]} opens`}
                    />{' '}
                    –
                    <Input
                      disabled={dis}
                      type="time"
                      className="w-[120px]"
                      value={w.end}
                      onChange={(e) => setWindow(d, i, 'end', e.target.value)}
                      aria-label={`${DAY_LABEL[d]} closes`}
                    />
                    <Button
                      disabled={dis}
                      variant="ghost"
                      size="icon"
                      aria-label="Remove window"
                      onClick={() =>
                        setHours((h) => ({ ...h, [d]: h[d].filter((_, j) => j !== i) }))
                      }
                    >
                      <Trash2 />
                    </Button>
                  </span>
                ))}
                <Button
                  disabled={dis}
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setHours((h) => ({ ...h, [d]: [...h[d], { start: '09:00', end: '17:00' }] }))
                  }
                >
                  <Plus /> {hours[d].length ? 'Add window' : 'Open'}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Transfers, after hours &amp; showings</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {(
              [
                ['allow_transfer', 'Allow live transfer to my phone when a caller asks'],
                ['transfer_during_hours_only', 'Only transfer during business hours'],
                ['hot_lead_transfer', 'Offer a transfer to clearly hot leads'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center justify-between gap-4 text-sm">
                <span>{label}</span>
                <Switch
                  disabled={dis}
                  checked={c.transfer_rules[k]}
                  onCheckedChange={(v) => up('transfer_rules', { ...c.transfer_rules, [k]: v })}
                />
              </label>
            ))}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="After hours">
                <Select
                  disabled={dis}
                  value={c.after_hours_behavior}
                  onChange={(e) =>
                    up(
                      'after_hours_behavior',
                      e.target.value as AssistantConfig['after_hours_behavior'],
                    )
                  }
                >
                  <option value="ai_full">Assistant helps fully, incl. booking</option>
                  <option value="ai_message_only">Assistant takes a message only</option>
                  <option value="forward">Forward calls to me</option>
                </Select>
              </Field>
              <Field label="During hours, when I am busy">
                <Input
                  disabled={dis}
                  value={c.business_hours_behavior}
                  onChange={(e) => up('business_hours_behavior', e.target.value)}
                />
              </Field>
              <Field label="Showing length (min)">
                <Input
                  disabled={dis}
                  type="number"
                  min={10}
                  max={240}
                  value={c.showing_duration_minutes}
                  onChange={(e) => up('showing_duration_minutes', Number(e.target.value))}
                />
              </Field>
              <Field label="Buffer between showings (min)">
                <Input
                  disabled={dis}
                  type="number"
                  min={0}
                  max={120}
                  value={c.buffer_minutes}
                  onChange={(e) => up('buffer_minutes', Number(e.target.value))}
                />
              </Field>
              <Field label="Minimum notice (hours)">
                <Input
                  disabled={dis}
                  type="number"
                  min={0}
                  max={168}
                  value={c.min_notice_hours}
                  onChange={(e) => up('min_notice_hours', Number(e.target.value))}
                />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Compliance</CardTitle>
            <CardDescription>
              Check your local call-recording laws. The AI disclosure is always spoken.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Field label="AI disclosure">
              <Textarea
                disabled={dis}
                rows={2}
                value={c.ai_disclosure_text}
                onChange={(e) => up('ai_disclosure_text', e.target.value)}
              />
            </Field>
            <label className="flex items-center justify-between gap-4 text-sm">
              <span>Record calls</span>
              <Switch
                disabled={dis}
                checked={c.recording_enabled}
                onCheckedChange={(v) => up('recording_enabled', v)}
              />
            </label>
            {c.recording_enabled && (
              <Field label="Recording notice">
                <Textarea
                  disabled={dis}
                  rows={2}
                  value={c.recording_notice_text}
                  onChange={(e) => up('recording_notice_text', e.target.value)}
                />
              </Field>
            )}
          </CardContent>
        </Card>

        <div className="sticky bottom-3 z-10 flex items-center justify-between gap-3 rounded-xl border bg-card/95 p-3 shadow-lg backdrop-blur">
          <p className="text-xs text-muted-foreground">
            {dis
              ? 'Only owners can edit assistant settings.'
              : 'Unsaved changes are previewed on the right.'}
          </p>
          <Button onClick={save} disabled={pending || dis}>
            {pending && <Loader2 className="animate-spin" />} Save changes
          </Button>
        </div>
      </div>

      <aside className="xl:sticky xl:top-20 xl:self-start">
        <Card>
          <CardHeader>
            <CardTitle>Live prompt preview</CardTitle>
            <CardDescription>
              Exactly what the model is told. Template {preview?.version ?? '…'}.
            </CardDescription>
            <div className="mt-2 inline-flex rounded-lg bg-secondary p-1 text-xs font-medium">
              {(
                [
                  ['opening', 'Opening line'],
                  ['voice', 'Voice prompt'],
                  ['backend', 'Business rules'],
                ] as const
              ).map(([k, l]) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className={`rounded-md px-2.5 py-1 transition ${tab === k ? 'bg-card shadow-sm' : 'text-muted-foreground'}`}
                >
                  {l}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <pre className="scrollbar-thin max-h-[640px] overflow-auto whitespace-pre-wrap rounded-lg bg-secondary/60 p-3 text-xs leading-relaxed">
              {preview
                ? tab === 'opening'
                  ? preview.opening
                  : tab === 'voice'
                    ? preview.voice
                    : preview.backend
                : 'Rendering…'}
            </pre>
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}
