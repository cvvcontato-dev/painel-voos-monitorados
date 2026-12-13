let queue;
beforeEach(() => { jest.resetModules(); queue = require('../services/priceQueue'); });
function deferred() { let resolve; const promise = new Promise(r => {resolve=r;}); return {promise, resolve}; }
test('reserva antes de carregar, impedindo sobreposição manual e agendada', async () => {
  const pending = deferred();
  const first = queue.start({source:'manual',load:()=>pending.promise,process:jest.fn()});
  expect(queue.snapshot().running).toBe(true);
  expect(() => queue.start({source:'agendado',load:async()=>[],process:jest.fn()})).toThrow('Já existe');
  pending.resolve([]); await first.done;
  expect(queue.snapshot().running).toBe(false);
  await queue.start({source:'agendado',load:async()=>[],process:jest.fn()}).done;
});
test('processa um por vez, continua após exceção e informa resultados', async () => {
  const pending=deferred(); const seen=[];
  const process=jest.fn(async f => {seen.push(f.id); if(f.id===1){await pending.promise;return {status:'sucesso'}} if(f.id===2)throw Error('falha simulada');return {status:'ignorado'};});
  const log=jest.spyOn(console,'error').mockImplementation(()=>{});
  const job=queue.start({source:'manual',load:async()=>[{id:1},{id:2},{id:3}],process});
  await Promise.resolve(); expect(seen).toEqual([1]);
  expect(() => queue.start({source:'individual',load:async()=>[],process})).toThrow();
  pending.resolve();await job.done;
  expect(seen).toEqual([1,2,3]);
  expect(queue.snapshot()).toMatchObject({running:false,total:3,completed:3,success:1,failed:1,skipped:1});
  log.mockRestore();
});
test('libera fila se carregar voos falhar', async()=>{
  const log=jest.spyOn(console,'error').mockImplementation(()=>{});
  await queue.start({source:'manual',load:async()=>{throw Error('db')},process:jest.fn()}).done;
  expect(queue.snapshot()).toMatchObject({running:false,total:0,error:expect.any(String)});
  await queue.start({source:'manual',load:async()=>[],process:jest.fn()}).done;
  expect(queue.snapshot().error).toBeNull();log.mockRestore();
});
test('stopOnBlocked interrompe o lote ao primeiro bloqueio preservando voos restantes', async () => {
  const seen = [];
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const process = jest.fn(async f => {
    seen.push(f.id);
    if (f.id === 1) return { id: 1, status: 'sucesso' };
    if (f.id === 2) return { id: 2, status: 'bloqueado' };
    return { id: 3, status: 'sucesso' };
  });
  await queue.start({
    source: 'agendado',
    load: async () => [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
    process,
    stopOnBlocked: true
  }).done;
  expect(seen).toEqual([1, 2]);
  expect(queue.snapshot()).toMatchObject({
    running: false,
    total: 4,
    completed: 2,
    success: 1,
    failed: 1,
    blocked: 1,
    abortedByBlock: true,
    error: expect.stringContaining('2 voo(s) restante(s)')
  });
  log.mockRestore();
});
test('delayMs aguarda entre voos processados e não após voo ignorado', async () => {
  jest.useFakeTimers();
  const seen = [];
  const process = jest.fn(async f => {
    seen.push(f.id);
    if (f.id === 2) return { id: 2, status: 'ignorado' };
    return { id: f.id, status: 'sucesso' };
  });
  const job = queue.start({
    source: 'manual',
    load: async () => [{ id: 1 }, { id: 2 }, { id: 3 }],
    process,
    delayMs: 5000
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(seen).toEqual([1]);
  await jest.advanceTimersByTimeAsync(4999);
  expect(seen).toEqual([1]);
  await jest.advanceTimersByTimeAsync(1);
  await Promise.resolve();
  expect(seen).toEqual([1, 2, 3]);
  await job.done;
  jest.useRealTimers();
});
