'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { api, type ApiError } from '@/lib/api';
import { Dialog, Form } from './ui';

export type Stage = { id: string; name: string; probability: number; kind: string };
export type Deal = { id: string; name: string; amount: number | null; close_date: string; stage_id: string; version: number; company: string | null; owner: string; kind: string; pipeline_id: string };
export const usePipelines = () => useQuery<{ data: { id: string; name: string; stages: Stage[] }[] }>({ queryKey: ['pipelines'], queryFn: () => api('/pipelines') });

/** Moving a deal, shared by the board and the deal page. Losing a deal first asks for the reason. */
export function useMove() {
  const cache = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [losing, setLosing] = useState<{ deal: Deal; stage: Stage } | null>(null);
  const send = (deal: Deal, stage: Stage, lostReason?: string) => api(`/opportunities/${deal.id}/move`, 'POST', { stageId: stage.id, version: deal.version, lostReason }).finally(() => cache.invalidateQueries());
  const move = (deal: Deal, stage: Stage) => {
    setError(null);
    if (stage.id === deal.stage_id) return;
    if (stage.kind === 'lost') setLosing({ deal, stage });
    else send(deal, stage).catch((e: ApiError) => setError(e));
  };
  const dialog = <Dialog title="Why was this deal lost?" open={Boolean(losing)} onClose={() => setLosing(null)}><Form action="Mark as lost" onCancel={() => setLosing(null)} schema={z.object({ reason: z.string().trim().min(1, 'Write a short reason.').max(300) })} fields={[{ name: 'reason', label: 'Reason' }]} onSave={async (v) => { await send(losing!.deal, losing!.stage, v.reason); setLosing(null); }} /></Dialog>;
  return { move, dialog, error };
}
