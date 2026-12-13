const { randomUUID } = require('crypto');
let current = null;
function snapshot() { return current ? { ...current.public } : null; }
function start({ source, load, process, delayMs = 0, stopOnBlocked = false }) {
  if (current?.public.running) {
    const error = new Error('Já existe uma atualização de preços em andamento. Aguarde terminar.');
    error.code = 'PRICE_CHECK_BUSY';
    throw error;
  }
  const job = {
    public: {
      id: randomUUID(),
      source,
      running: true,
      total: 0,
      completed: 0,
      success: 0,
      failed: 0,
      skipped: 0,
      blocked: 0,
      abortedByBlock: false,
      error: null
    },
    results: []
  };
  current = job;
  job.done = (async () => {
    try {
      const flights = await load();
      job.public.total = flights.length;
      let shouldDelayNext = false;
      for (let i = 0; i < flights.length; i++) {
        const flight = flights[i];
        if (shouldDelayNext && delayMs > 0) {
          await new Promise(r => setTimeout(r, delayMs));
        }
        let result;
        try {
          result = await process(flight);
          job.results.push(result);
          if (result.status === 'sucesso') {
            job.public.success++;
            shouldDelayNext = true;
          } else if (result.status === 'ignorado') {
            job.public.skipped++;
            shouldDelayNext = false;
          } else if (result.status === 'bloqueado') {
            job.public.failed++;
            job.public.blocked++;
            shouldDelayNext = true;
          } else {
            job.public.failed++;
            shouldDelayNext = true;
          }
        } catch (error) {
          job.public.failed++;
          shouldDelayNext = true;
          result = { id: flight.id, status: 'falha', motivo: 'Erro ao atualizar este voo' };
          job.results.push(result);
          console.error(`[PRICE-QUEUE] Voo #${flight.id}:`, error.message);
        }
        job.public.completed++;

        if (result?.status === 'bloqueado' && stopOnBlocked) {
          job.public.abortedByBlock = true;
          const remaining = flights.length - (i + 1);
          job.public.error = remaining > 0
            ? `Atualização pausada: o Google bloqueou temporariamente as consultas (${remaining} voo(s) restante(s) preservado(s) para não agravar o limite).`
            : 'O Google bloqueou temporariamente as consultas deste servidor (tráfego incomum).';
          console.log(`[PRICE-QUEUE] Bloqueio detectado no voo #${flight.id}; interrompendo lote (${remaining} restante(s)).`);
          break;
        }
      }
    } catch (error) {
      job.public.error = 'Não foi possível carregar os voos para atualização.';
      console.error('[PRICE-QUEUE]', error.message);
    } finally { job.public.running = false; }
    return job.results;
  })();
  return { status: snapshot(), done: job.done };
}
module.exports = { start, snapshot };
