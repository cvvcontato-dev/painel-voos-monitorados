import React, { useEffect, useState, useMemo } from 'react';
import VoucherCanonicalV1 from './voucher-templates/VoucherCanonicalV1';
import VoucherCompactoV1 from './voucher-templates/VoucherCompactoV1';
import * as api from '../api/voucherClient';

const STYLES = {
  institucional: VoucherCanonicalV1,
  compacto: VoucherCompactoV1,
};

export default function VoucherPreviewPage({ id, isExport }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const isPrivacy = new URLSearchParams(window.location.search).get('privacy') === '1';

  useEffect(() => {
    api.get(id)
      .then(v => setData(v.unified))
      .catch(e => setErr(e.message));
  }, [id]);

  const displayData = useMemo(() => {
    if (!data) return null;
    if (!isPrivacy) return data;
    return {
      ...data,
      reservation: {
        ...data.reservation,
        locator: '••••••',
        secondaryLocator: data.reservation?.secondaryLocator ? '••••••' : undefined,
      },
      passengers: (data.passengers || []).map((p, idx) => ({
        ...p,
        name: `Cliente ${idx + 1}`
      })),
      trips: (data.trips || []).map(t => ({
        ...t,
        locator: t.locator ? '••••••' : undefined
      }))
    };
  }, [data, isPrivacy]);

  if (err) return <div style={{ padding: 20, color: 'red' }}>{err}</div>;
  if (!displayData) return <div style={{ padding: 20 }}>Carregando…</div>;

  const Tpl = STYLES[displayData.templateStyle || 'institucional'] || VoucherCanonicalV1;

  return (
    <div style={{
      background: isExport ? '#fff' : '#eee',
      minHeight: '100vh',
      display: 'flex',
      justifyContent: 'center',
      padding: isExport ? 0 : 20,
    }}>
      <Tpl data={displayData} />
    </div>
  );
}
