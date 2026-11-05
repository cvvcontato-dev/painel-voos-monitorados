import React, { useEffect, useState, useMemo } from 'react';
import VoucherCanonicalV1 from './voucher-templates/VoucherCanonicalV1';
import VoucherCompactoV1 from './voucher-templates/VoucherCompactoV1';
import api from '../hooks/useApi';

// Renderiza o voucher de voo de um PACOTE (a partir de package.flights),
// reusando o mesmo dispatch de template do VoucherPreviewPage. Consumido pelo
// Playwright via /voucher-preview/pacote/:id?export=1 para gerar o PDF anexo.
const STYLES = {
  institucional: VoucherCanonicalV1,
  compacto: VoucherCompactoV1,
};

export default function PackageFlightPreviewPage({ id, isExport }) {
  const [flights, setFlights] = useState(null);
  const [err, setErr] = useState(null);
  const isPrivacy = new URLSearchParams(window.location.search).get('privacy') === '1';

  useEffect(() => {
    api.get(`/api/packages/${id}`)
      .then(r => setFlights((r.data && r.data.package && r.data.package.flights) || null))
      .catch(e => setErr(e.message));
  }, [id]);

  const displayFlights = useMemo(() => {
    if (!flights) return null;
    if (!isPrivacy) return flights;
    return {
      ...flights,
      reservation: {
        ...flights.reservation,
        locator: '••••••',
        secondaryLocator: flights.reservation?.secondaryLocator ? '••••••' : undefined,
      },
      passengers: (flights.passengers || []).map((p, idx) => ({
        ...p,
        name: `Cliente ${idx + 1}`
      })),
      trips: (flights.trips || []).map(t => ({
        ...t,
        locator: t.locator ? '••••••' : undefined
      }))
    };
  }, [flights, isPrivacy]);

  if (err) return <div style={{ padding: 20, color: 'red' }}>{err}</div>;
  if (!displayFlights) return <div style={{ padding: 20 }}>Carregando…</div>;

  const Tpl = STYLES[displayFlights.templateStyle || 'institucional'] || VoucherCanonicalV1;

  return (
    <div style={{
      background: isExport ? '#fff' : '#eee',
      minHeight: '100vh',
      display: 'flex',
      justifyContent: 'center',
      padding: isExport ? 0 : 20,
    }}>
      <Tpl data={displayFlights} />
    </div>
  );
}
