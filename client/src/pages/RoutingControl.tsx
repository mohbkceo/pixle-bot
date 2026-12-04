import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { routingSettingsSchema, type RoutingSettings } from '@nb/shared';
import { Button, Card, ErrorState, Field, Input, Select, Spinner, Switch, useToast } from '../components/ui';
import { api, errorText } from '../lib/api';
import type { ConceptListItem } from '../lib/types';

const weights: Array<[keyof RoutingSettings['weights'], string]> = [
  ['service', 'Service'], ['output', 'Output mode'], ['style', 'Creative style'], ['materials', 'Materials and colors'], ['activity', 'Business activity'], ['priority', 'Priority'],
];

export function RoutingControl({ canEdit }: { canEdit: boolean }) {
  const settings = useQuery({ queryKey: ['routing'], queryFn: () => api.get<RoutingSettings>('/ai/routing') });
  if (settings.isPending) return <Spinner />;
  if (settings.isError) return <ErrorState error={settings.error} retry={() => settings.refetch()} />;
  return <RoutingForm canEdit={canEdit} initial={settings.data} key={JSON.stringify(settings.data)} />;
}

function RoutingForm({ canEdit, initial }: { canEdit: boolean; initial: RoutingSettings }) {
  const [value, setValue] = useState(initial);
  const toast = useToast();
  const queryClient = useQueryClient();
  const concepts = useQuery({ queryKey: ['routing-fallbacks'], queryFn: () => api.get<ConceptListItem[]>('/concepts') });
  const fallbacks = (concepts.data ?? []).filter((concept) => concept.slug && concept.enabled && concept.publishedVersion && concept.metadata?.automatic && concept.metadata.category === 'general');
  const save = useMutation({
    mutationFn: () => api.put<RoutingSettings>('/ai/routing', routingSettingsSchema.parse(value)),
    onSuccess: (saved) => { queryClient.setQueryData(['routing'], saved); toast('good', 'Routing settings saved'); },
    onError: (error) => toast('bad', errorText(error)),
  });
  return (
    <Card title="Concept routing">
      <form onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
        <fieldset disabled={!canEdit} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Selection mode"><Select value={value.mode} onChange={(event) => setValue({ ...value, mode: event.target.value as RoutingSettings['mode'] })}>
              <option value="automatic">Automatic</option><option value="manual">Manual service selection</option><option value="legacy">Legacy</option>
            </Select></Field>
            <Field label="Fallback concept"><Select value={value.fallbackSlug} onChange={(event) => setValue({ ...value, fallbackSlug: event.target.value })}>
              {!fallbacks.some((concept) => concept.slug === value.fallbackSlug) && <option value={value.fallbackSlug}>{value.fallbackSlug}</option>}
              {fallbacks.map((concept) => <option key={concept.id} value={concept.slug}>{concept.name}</option>)}
            </Select></Field>
            {([['confidenceThreshold', 'Classification confidence', 0, 1],
              ['referenceLimit', 'Maximum reference images', 1, 16], ['revisionLimit', 'Revisions per design', 0, 20],
              ['maxQualityRegenerations', 'Quality regeneration attempts', 0, 1]] as const).map(([key, label, min, max]) =>
              <Field key={key} label={label}><Input type="number" min={min} max={max} step={key === 'confidenceThreshold' ? 0.01 : 1} value={value[key]}
                onChange={(event) => setValue({ ...value, [key]: +event.target.value })} /></Field>)}
          </div>
          <label className="flex items-center gap-2">
            <Switch checked={value.validateQuality} disabled={!canEdit} onChange={(validateQuality) => setValue({ ...value, validateQuality })} label="Check output lettering" />
            Check output lettering with the configured vision model
          </label>
          <details className="rounded-lg border border-line p-3">
            <summary className="cursor-pointer text-sm font-semibold">Scoring weights</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {weights.map(([key, label]) => <Field key={key} label={label}><Input type="number" min={0} max={100} value={value.weights[key]}
                onChange={(event) => setValue({ ...value, weights: { ...value.weights, [key]: +event.target.value } })} /></Field>)}
            </div>
          </details>
          {canEdit && <Button type="submit" variant="primary" loading={save.isPending}>Save routing settings</Button>}
        </fieldset>
      </form>
    </Card>
  );
}
