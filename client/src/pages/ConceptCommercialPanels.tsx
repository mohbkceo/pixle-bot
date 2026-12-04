import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { OUTPUT_MODES, REFERENCE_ROLES, SERVICE_IDS, SERVICES, conceptMetadataSchema, type ConceptMetadata, type ReferenceRole } from '@nb/shared';
import { Button, Card, Field, Input, Select, Switch, Textarea, useToast } from '../components/ui';
import { api, errorText } from '../lib/api';
import type { Concept, ConceptMedia } from '../lib/types';

const display = (value: string) => value.replaceAll('_', ' ');
const csv = (value: string) => value.split(',').map((part) => part.trim()).filter(Boolean);
export const conceptMediaUrl = (conceptId: string, mediaId: string) => `/api/v1/concepts/${conceptId}/media/${mediaId}`;

export function ConceptCommercialSettings({ concept, canEdit, refresh }: { concept: Concept; canEdit: boolean; refresh: () => void }) {
  const initial = concept.metadata ?? conceptMetadataSchema.parse({});
  const [metadata, setMetadata] = useState(initial);
  const [lists, setLists] = useState({
    materials: initial.materials.join(', '), colors: initial.colors.join(', '), activities: initial.activities.join(', '), tags: initial.tags.join(', '),
    en: initial.keywords.en.join(', '), fr: initial.keywords.fr.join(', '), ar: initial.keywords.ar.join(', '),
  });
  const toast = useToast();
  const save = useMutation({
    mutationFn: () => {
      const { materials, colors, activities, tags, en, fr, ar } = lists;
      const parsed = conceptMetadataSchema.parse({ ...metadata, materials: csv(materials), colors: csv(colors), activities: csv(activities),
        tags: csv(tags), keywords: { en: csv(en), fr: csv(fr), ar: csv(ar) } });
      return api.patch(`/concepts/${concept.id}`, { metadata: parsed });
    },
    onSuccess: () => { toast('good', 'Commercial settings saved'); refresh(); },
    onError: (error) => toast('bad', errorText(error)),
  });
  const change = <K extends keyof ConceptMetadata>(key: K, value: ConceptMetadata[K]) => setMetadata((previous) => ({ ...previous, [key]: value }));

  return (
    <Card title="Commercial settings">
      <form onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
        <fieldset disabled={!canEdit} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Service category">
              <Select value={metadata.category ?? ''} onChange={(event) => change('category', SERVICE_IDS.find((id) => id === event.target.value) ?? null)}>
                <option value="">Unclassified</option>
                {SERVICE_IDS.map((id) => <option key={id} value={id}>{SERVICES[id].label.en}</option>)}
              </Select>
            </Field>
            <Field label="Creative style"><Input value={metadata.style} onChange={(event) => change('style', event.target.value)} maxLength={120} /></Field>
          </div>
          <label className="flex items-center gap-2">
            <Switch checked={metadata.automatic} onChange={(value) => change('automatic', value)} disabled={!canEdit} label="Allow automatic selection" />
            Automatic selection
          </label>
          <details className="rounded-lg border border-line px-3 py-2.5">
            <summary className="cursor-pointer text-[13px] font-semibold">Routing and output</summary>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <Field label="Selection priority"><Input type="number" min={0} max={100} value={metadata.priority} onChange={(event) => change('priority', +event.target.value)} /></Field>
              <Field label="Suggested aspect ratio"><Input placeholder="3:2" value={metadata.suggestedAspectRatio ?? ''} onChange={(event) => change('suggestedAspectRatio', event.target.value || null)} /></Field>
              {([['materials', 'Materials'], ['colors', 'Colors'], ['activities', 'Business activities'], ['tags', 'Tags']] as const).map(([key, label]) =>
                <Field key={key} label={label}><Input value={lists[key]} onChange={(event) => setLists({ ...lists, [key]: event.target.value })} placeholder="Comma separated" /></Field>)}
              <Field label="Compatible services">
                <Select multiple size={5} value={metadata.compatibleServices} onChange={(event) => change('compatibleServices', SERVICE_IDS.filter((id) => Array.from(event.target.selectedOptions).some((option) => option.value === id)))}>
                  {SERVICE_IDS.map((id) => <option key={id} value={id}>{SERVICES[id].label.en}</option>)}
                </Select>
              </Field>
              <Field label="Output modes">
                <Select multiple size={3} value={metadata.outputModes} onChange={(event) => change('outputModes', OUTPUT_MODES.filter((mode) => Array.from(event.target.selectedOptions).some((option) => option.value === mode)))}>
                  {OUTPUT_MODES.map((mode) => <option key={mode} value={mode}>{display(mode)}</option>)}
                </Select>
              </Field>
              {([['en', 'English keywords'], ['fr', 'French keywords'], ['ar', 'Arabic keywords']] as const).map(([key, label]) =>
                <Field key={key} label={label}><Textarea dir={key === 'ar' ? 'rtl' : 'ltr'} rows={2} value={lists[key]} onChange={(event) => setLists({ ...lists, [key]: event.target.value })} /></Field>)}
            </div>
          </details>
          {canEdit && <Button type="submit" variant="primary" loading={save.isPending}>Save commercial settings</Button>}
        </fieldset>
      </form>
    </Card>
  );
}

export function ConceptReferences({ concept, canEdit, refresh }: { concept: Concept; canEdit: boolean; refresh: () => void }) {
  const [role, setRole] = useState<ReferenceRole>('design_inspiration');
  const [description, setDescription] = useState('');
  const toast = useToast();
  const base = `/concepts/${concept.id}`;
  const gallery = concept.gallery ?? [];
  const edit = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => refresh(),
    onError: (error) => toast('bad', errorText(error)),
  });
  const upload = (file: File, target: 'preview' | 'gallery') => {
    const form = new FormData();
    form.set('image', file);
    form.set('role', role);
    form.set('description', description);
    edit.mutate(() => api.post(`${base}/media/${target}`, form));
  };
  const move = (index: number, step: number) => {
    const ids = gallery.map((item) => item.id);
    const other = index + step;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    edit.mutate(() => api.put(`${base}/gallery/order`, { ids }));
  };
  const patch = (item: ConceptMedia, body: Partial<ConceptMedia>) => edit.mutate(() => api.patch(`${base}/gallery/${item.id}`, body));

  return (
    <Card title="References and preview">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          {concept.preview && <a href={conceptMediaUrl(concept.id, concept.preview.id)} target="_blank" rel="noreferrer">
            <img src={conceptMediaUrl(concept.id, concept.preview.id)} alt={`${concept.name} preview`} className="h-24 w-36 rounded-md object-cover" />
          </a>}
          {canEdit && <Field label={concept.preview ? 'Replace preview' : 'Upload preview'}>
            <Input type="file" accept="image/png,image/jpeg,image/webp" disabled={edit.isPending} onChange={(event) => {
              const file = event.target.files?.[0]; if (file) upload(file, 'preview'); event.target.value = '';
            }} />
          </Field>}
          {canEdit && concept.preview && <Button size="sm" disabled={edit.isPending} onClick={() => edit.mutate(() => api.del(`${base}/preview`))}>Remove preview</Button>}
        </div>
        <ul className="divide-y divide-line">
          {gallery.map((item, index) => (
            <li key={item.id} className="flex flex-wrap items-center gap-3 py-3">
              <a href={conceptMediaUrl(concept.id, item.id)} target="_blank" rel="noreferrer"><img alt={item.description || display(item.role)} src={conceptMediaUrl(concept.id, item.id)} loading="lazy" className="size-16 rounded-md object-cover" /></a>
              <div className="min-w-28 flex-1"><p className="text-sm capitalize">{display(item.role)}</p><p className="text-xs text-ink-3">{item.description}</p></div>
              {canEdit && <>
                <Select aria-label="Reference role" className="max-w-40" disabled={edit.isPending} value={item.role} onChange={(event) => patch(item, { role: event.target.value as ReferenceRole })}>
                  {REFERENCE_ROLES.map((value) => <option key={value} value={value}>{display(value)}</option>)}
                </Select>
                <Input aria-label="Reference priority" className="w-20" type="number" min={0} max={100} defaultValue={item.priority} onBlur={(event) => {
                  if (event.target.validity.valid && event.target.value !== '' && +event.target.value !== item.priority) patch(item, { priority: +event.target.value });
                }} />
                <Switch checked={item.enabled} onChange={(enabled) => patch(item, { enabled })} label="Use reference" disabled={edit.isPending} />
                <Button size="sm" disabled={edit.isPending || index === 0} onClick={() => move(index, -1)}>Up</Button>
                <Button size="sm" disabled={edit.isPending || index === gallery.length - 1} onClick={() => move(index, 1)}>Down</Button>
                <Button size="sm" disabled={edit.isPending} onClick={() => edit.mutate(() => api.del(`${base}/gallery/${item.id}`))}>Remove</Button>
              </>}
            </li>
          ))}
        </ul>
        {canEdit && gallery.length < 16 && <div className="grid gap-3 sm:grid-cols-3">
          <Field label="New reference role"><Select value={role} onChange={(event) => setRole(event.target.value as ReferenceRole)}>
            {REFERENCE_ROLES.map((value) => <option key={value} value={value}>{display(value)}</option>)}
          </Select></Field>
          <Field label="Description"><Input maxLength={300} value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
          <Field label="Upload reference"><Input type="file" accept="image/png,image/jpeg,image/webp" disabled={edit.isPending} onChange={(event) => {
            const file = event.target.files?.[0]; if (file) upload(file, 'gallery'); event.target.value = '';
          }} /></Field>
        </div>}
      </div>
    </Card>
  );
}
