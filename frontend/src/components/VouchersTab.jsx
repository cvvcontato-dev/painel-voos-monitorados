import { useEffect, useRef, useState } from 'react';
import { useForm, useFieldArray } from 'react-hook-form';
import {
  UploadCloud, FileText, Save, Download, Trash2, Plus, X, RefreshCw, Settings as SettingsIcon, ChevronDown, ChevronUp, Mail, Camera, Link2, Check, MessageCircle, Ticket, EyeOff
} from 'lucide-react';
import * as api from '../api/voucherClient';
import useBackClose from '../hooks/useBackClose';
import { usePrivacy } from '../hooks/usePrivacy';
import WhatsAppMessageModal from './WhatsAppMessageModal';
import SmartProcessingModal from './SmartProcessingModal';
import useSmartProgress from '../hooks/useSmartProgress';
import EmptyState from './EmptyState';
import VoucherBoardingCard from './VoucherBoardingCard';

const inputCls =
  "w-full px-3 py-2.5 md:py-2 min-h-[44px] md:min-h-0 rounded-lg transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent border text-sm " +
  "bg-white text-slate-900 placeholder-slate-400 border-slate-300 " +
  "dark:bg-slate-800/50 dark:text-slate-100 dark:placeholder-slate-400 dark:border-slate-700";

const labelCls = "block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1";

const sectionCls =
  "border border-slate-200 dark:border-slate-700/60 rounded-xl p-4 bg-white/70 dark:bg-slate-900/30";

let _itemSeq = 0;
function newItemId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `item-${Date.now()}-${_itemSeq++}`;
}

export default function VouchersTab({ showToast }) {
  const { enabled: privacyOn } = usePrivacy();
  const [list, setList] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [current, setCurrent] = useState(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState({ contact_phone: '', contact_email: '', contact_site: '', contact_extra: '' });
  const [savingSettings, setSavingSettings] = useState(false);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  useBackClose(emailModalOpen, () => setEmailModalOpen(false));
  const [emailRecipients, setEmailRecipients] = useState('');
  const [emailMessage, setEmailMessage] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [whatsAppModalOpen, setWhatsAppModalOpen] = useState(false);
  const smartProgress = useSmartProgress();

  const [itinerarioUrl, setItinerarioUrl] = useState('');

  const resolveUrl = async () => {
    if (itinerarioUrl) return itinerarioUrl;
    if (!selectedId) return null;
    try {
      const v = await api.get(selectedId);
      const url = v?.itinerario_token
        ? `${window.location.origin}/itinerario/${v.itinerario_token}`
        : (v?.itinerario_url || null);
      if (url) {
        setItinerarioUrl(url);
        return url;
      }
    } catch { /* ignore */ }
    return null;
  };

  const handleCopyLink = async () => {
    const url = await resolveUrl();
    if (!url) {
      showToast?.('Link do itinerário ainda indisponível', 'error');
      return;
    }
    navigator.clipboard.writeText(url).then(() => {
      setCopiedLink(true);
      showToast?.('Link do itinerário copiado!', 'success');
      setTimeout(() => setCopiedLink(false), 2000);
    }).catch(() => {
      showToast?.('Erro ao copiar link', 'error');
    });
  };

  const handleShareWhatsApp = async () => {
    const url = await resolveUrl();
    if (!url) {
      showToast?.('Link do itinerário ainda indisponível', 'error');
      return;
    }
    const loc = current?.reservation?.locator ? ` (Localizador: ${current.reservation.locator})` : '';
    const msg = `Olá! Segue o link com o itinerário e informações da sua viagem${loc}:\n\n${url}\n\nVocê também pode baixar o voucher em PDF diretamente pelo link.`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
  };
  // Modo de upload: 'single' (1 voucher) ou 'multi' (2 a 8: ida + internos + volta)
  const [uploadMode, setUploadMode] = useState('single');
  const [multiItems, setMultiItems] = useState([{ id: newItemId(), file: null, role: 'ida' }]);
  const [combining, setCombining] = useState(false);
  const [errorIndex, setErrorIndex] = useState(-1);
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const iframeRef = useRef(null);

  const { register, control, handleSubmit, reset } = useForm({
    defaultValues: { reservation: {}, passengers: [], trips: [] },
  });
  const passengers = useFieldArray({ control, name: 'passengers' });
  const trips = useFieldArray({ control, name: 'trips' });

  useEffect(() => { refresh(); loadSettings(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Recarrega o iframe de preview ao alternar o modo de privacidade ou trocar de voucher
  useEffect(() => {
    if (selectedId && iframeRef.current) {
      iframeRef.current.src = `/voucher-preview/${selectedId}?${privacyOn ? 'privacy=1&' : ''}ts=${Date.now()}`;
    }
  }, [privacyOn, selectedId]);

  async function loadSettings() {
    try {
      const s = await api.getSettings();
      setSettings({
        contact_phone: s?.contact_phone || '',
        contact_email: s?.contact_email || '',
        contact_site: s?.contact_site || '',
        contact_extra: s?.contact_extra || '',
      });
    } catch (err) {
      // silencioso — settings ainda podem não existir
    }
  }

  async function saveSettings() {
    setSavingSettings(true);
    try {
      const s = await api.updateSettings(settings);
      setSettings({
        contact_phone: s?.contact_phone || '',
        contact_email: s?.contact_email || '',
        contact_site: s?.contact_site || '',
        contact_extra: s?.contact_extra || '',
      });
      // Recarrega o preview para refletir as novas infos de contato
      if (selectedId && iframeRef.current) {
        iframeRef.current.src = `/voucher-preview/${selectedId}?ts=${Date.now()}`;
      }
      showToast?.('Configurações salvas', 'success');
    } catch (err) {
      showToast?.(err?.response?.data?.error || 'Falha ao salvar configurações', 'error');
    } finally {
      setSavingSettings(false);
    }
  }

  async function refresh() {
    try {
      const data = await api.list();
      setList(Array.isArray(data) ? data : (data.items || []));
    } catch (err) {
      showToast?.(err?.response?.data?.detail || 'Falha ao listar vouchers', 'error');
    }
  }

  async function select(id) {
    setLoading(true);
    try {
      const v = await api.get(id);
      const unified = v.unified || v;
      setSelectedId(id);
      setCurrent(unified);
      const url = v?.itinerario_token
        ? `${window.location.origin}/itinerario/${v.itinerario_token}`
        : (v?.itinerario_url || '');
      setItinerarioUrl(url);
      reset({
        reservation: unified.reservation || {},
        passengers: unified.passengers || [],
        trips: unified.trips || [],
      });
    } catch (err) {
      showToast?.(err?.response?.data?.detail || 'Falha ao carregar voucher', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function onUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    smartProgress.start({
      title: 'Lendo Dados da Reserva com IA',
      subtitle: 'Analisando comprovante e gerando itinerário oficial...',
      steps: [
        { title: 'Lendo dados da reserva com IA...', desc: 'Interpretando localizador, passageiros e horários de voo' },
        { title: 'Formatando arte e itinerário...', desc: 'Estruturando conexões, franquia de bagagem e valores' },
        { title: 'Voucher pronto!', desc: 'Gerando itinerário oficial e link público seguro' }
      ]
    });
    try {
      const r = await api.upload(file);
      await refresh();
      if (r?.id) await select(r.id);
      smartProgress.complete();
      showToast?.('Voucher importado com sucesso', 'success');
    } catch (err) {
      const serverMsg = err?.response?.data?.error || err?.response?.data?.detail;
      smartProgress.fail(serverMsg || 'Falha no processamento do voucher');
      showToast?.(serverMsg || 'Falha no upload do voucher', 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  }

  // --- Modo multi-arquivo (multidestinos) ---
  function addMultiItem() {
    setMultiItems(items => (items.length >= 8 ? items : [...items, { id: newItemId(), file: null, role: 'interno' }]));
  }
  function removeMultiItem(id) {
    setMultiItems(items => items.filter(it => it.id !== id));
  }
  function setMultiItemFile(id, file) {
    setMultiItems(items => items.map(it => (it.id === id ? { ...it, file } : it)));
  }
  function setMultiItemRole(id, role) {
    setMultiItems(items => items.map(it => (it.id === id ? { ...it, role } : it)));
  }
  function moveMultiItem(id, dir) {
    setMultiItems(items => {
      const idx = items.findIndex(it => it.id === id);
      const to = idx + dir;
      if (idx < 0 || to < 0 || to >= items.length) return items;
      const copy = [...items];
      const [it] = copy.splice(idx, 1);
      copy.splice(to, 0, it);
      return copy;
    });
  }

  const multiHasVolta = multiItems.some(it => it.role === 'volta');
  const multiValid = multiItems.length >= 2 && multiItems.every(it => it.file);

  async function onCombineUpload() {
    if (!multiValid) return;
    setCombining(true);
    setErrorIndex(-1);
    smartProgress.start({
      title: 'Combinando Multidestinos com IA',
      subtitle: `Processando ${multiItems.length} vouchers e consolidando itinerário...`,
      steps: [
        { title: 'Lendo múltiplos vouchers com IA...', desc: 'Extraindo dados de cada bilhete e trecho' },
        { title: 'Formatando arte e itinerário...', desc: 'Organizando ida, voos internos e volta' },
        { title: 'Itinerário unificado pronto!', desc: 'Gerando documento oficial e link público seguro' }
      ]
    });
    try {
      const r = await api.uploadCombine(multiItems.map(({ file, role }) => ({ file, role })));
      await refresh();
      if (r?.id) await select(r.id);
      smartProgress.complete();
      showToast?.('Vouchers combinados com sucesso', 'success');
      setMultiItems([{ id: newItemId(), file: null, role: 'ida' }]);
    } catch (err) {
      const serverMsg = err?.response?.data?.error || err?.response?.data?.detail;
      const m = /#(\d+)/.exec(serverMsg || '');
      if (m) setErrorIndex(parseInt(m[1], 10) - 1);
      smartProgress.fail(serverMsg || 'Falha ao combinar vouchers');
      showToast?.(serverMsg || 'Falha ao combinar vouchers', 'error');
    } finally {
      setCombining(false);
    }
  }

  async function handleExportDownload(format) {
    if (!selectedId) return;
    const isPdf = format === 'pdf';
    smartProgress.start({
      title: isPdf ? 'Gerando PDF do Itinerário' : 'Gerando Imagem PNG do Itinerário',
      subtitle: 'Compilando documento oficial em alta resolução...',
      steps: [
        { title: '1/3 Formatando arte e itinerário...', desc: 'Aplicando template oficial, logo e dados dos passageiros' },
        { title: isPdf ? '2/3 Renderizando PDF com motor de alta resolução...' : '2/3 Renderizando imagem em alta nitidez...', desc: 'Compilando páginas e QR Code de verificação' },
        { title: `3/3 ${isPdf ? 'PDF' : 'PNG'} pronto!`, desc: 'Iniciando download automático no seu dispositivo' }
      ]
    });

    try {
      const res = await fetch(api.exportUrl(selectedId, format), { credentials: 'include' });
      if (!res.ok) throw new Error('Falha ao gerar o documento');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeLoc = current?.voucher?.booking_code || current?.title || 'voucher';
      const cleanLoc = safeLoc.replace(/[^a-zA-Z0-9_-]/g, '');
      a.download = `Voucher-${cleanLoc}-${Date.now()}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      smartProgress.complete();
      showToast?.(`${format.toUpperCase()} baixado com sucesso!`, 'success');
    } catch (err) {
      smartProgress.fail(err.message || 'Erro ao gerar documento');
      showToast?.('Erro ao gerar exportação', 'error');
    }
  }

  async function onSave(data) {
    if (!selectedId) return;
    try {
      const payload = { ...(current || {}), ...data };
      if (current?.templateStyle) payload.templateStyle = current.templateStyle;
      const r = await api.update(selectedId, payload);
      setCurrent(r.unified || data);
      if (iframeRef.current) {
        iframeRef.current.src = `/voucher-preview/${selectedId}?ts=${Date.now()}`;
      }
      showToast?.('Voucher salvo', 'success');
    } catch (err) {
      showToast?.(err?.response?.data?.detail || 'Falha ao salvar voucher', 'error');
    }
  }

  async function changeTemplate(newStyle) {
    if (!selectedId || !current) return;
    const updated = { ...current, templateStyle: newStyle };
    try {
      const r = await api.update(selectedId, updated);
      setCurrent(r.unified || updated);
      if (iframeRef.current) {
        iframeRef.current.src = `/voucher-preview/${selectedId}?ts=${Date.now()}`;
      }
      showToast?.('Modelo alterado', 'success');
    } catch (err) {
      showToast?.(err?.response?.data?.detail || 'Falha ao alterar modelo', 'error');
    }
  }

  async function handleSendEmail() {
    if (!emailRecipients.trim() || sendingEmail || !selectedId) return;
    setSendingEmail(true);
    try {
      const result = await api.sendEmail(selectedId, emailRecipients, emailMessage);
      showToast?.(`E-mail enviado para ${result.sent} destinatário(s)`, 'success');
      setEmailModalOpen(false);
      setEmailRecipients('');
      setEmailMessage('');
    } catch (e) {
      showToast?.(`Erro ao enviar: ${e?.response?.data?.error || e.message}`, 'error');
    } finally {
      setSendingEmail(false);
    }
  }

  async function onDelete() {
    if (!selectedId) return;
    if (!window.confirm('Excluir este voucher?')) return;
    try {
      await api.remove(selectedId);
      setSelectedId(null);
      setCurrent(null);
      setItinerarioUrl('');
      reset({ reservation: {}, passengers: [], trips: [] });
      await refresh();
      showToast?.('Voucher excluído', 'success');
    } catch (err) {
      showToast?.(err?.response?.data?.detail || 'Falha ao excluir voucher', 'error');
    }
  }

  return (
    <div className="flex flex-col lg:flex-row gap-4 min-h-[calc(100vh-220px)]">
      {/* Coluna esquerda: lista + editor */}
      <div className="lg:w-1/2 flex flex-col gap-4 min-w-0">
        {/* Configurações da agência */}
        <div className={sectionCls}>
          <button
            type="button"
            onClick={() => setSettingsOpen(o => !o)}
            className="w-full flex items-center justify-between text-left cursor-pointer min-h-[44px] md:min-h-0"
          >
            <h3 className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
              <SettingsIcon className="w-4 h-4" /> Configurações da agência
            </h3>
            {settingsOpen ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
          </button>
          {settingsOpen && (
            <div className="mt-3 space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Exibidos no rodapé de todos os vouchers gerados.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Telefone</label>
                  <input
                    className={inputCls}
                    value={settings.contact_phone}
                    onChange={e => setSettings(s => ({ ...s, contact_phone: e.target.value }))}
                    placeholder="(11) 99999-9999"
                  />
                </div>
                <div>
                  <label className={labelCls}>E-mail</label>
                  <input
                    className={inputCls}
                    value={settings.contact_email}
                    onChange={e => setSettings(s => ({ ...s, contact_email: e.target.value }))}
                    placeholder="contato@clubedovoo.com.br"
                  />
                </div>
                <div>
                  <label className={labelCls}>Site</label>
                  <input
                    className={inputCls}
                    value={settings.contact_site}
                    onChange={e => setSettings(s => ({ ...s, contact_site: e.target.value }))}
                    placeholder="www.clubedovoo.com.br"
                  />
                </div>
                <div>
                  <label className={labelCls}>Texto adicional</label>
                  <input
                    className={inputCls}
                    value={settings.contact_extra}
                    onChange={e => setSettings(s => ({ ...s, contact_extra: e.target.value }))}
                    placeholder="CNPJ, endereço, etc."
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={saveSettings}
                  disabled={savingSettings}
                  className={`inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg text-white text-sm font-medium transition-all
                              ${savingSettings ? 'bg-indigo-400 cursor-wait' : 'bg-indigo-600 hover:bg-indigo-700 shadow-lg shadow-indigo-500/25 cursor-pointer'}`}
                >
                  <Save className="w-4 h-4" />
                  {savingSettings ? 'Salvando…' : 'Salvar configurações'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Upload */}
        <div className={sectionCls}>
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h3 className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                  <UploadCloud className="w-4 h-4" /> Importar voucher
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  PDF, PNG, JPEG ou WebP — extração automática dos dados.
                </p>
              </div>
              {/* Modo */}
              <div className="flex flex-col items-start md:flex-row md:items-center gap-0 md:gap-3 text-xs text-slate-600 dark:text-slate-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer min-h-[44px] md:min-h-0">
                  <input
                    type="radio"
                    className="w-5 h-5 md:w-auto md:h-auto"
                    name="uploadMode"
                    value="single"
                    checked={uploadMode === 'single'}
                    onChange={() => setUploadMode('single')}
                    disabled={uploading || combining}
                  />
                  Voucher único
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer min-h-[44px] md:min-h-0">
                  <input
                    type="radio"
                    className="w-5 h-5 md:w-auto md:h-auto"
                    name="uploadMode"
                    value="multi"
                    checked={uploadMode === 'multi'}
                    onChange={() => setUploadMode('multi')}
                    disabled={uploading || combining}
                  />
                  Multi-arquivo (ida + internos + volta)
                </label>
              </div>
            </div>

            {uploadMode === 'single' ? (
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => cameraInputRef.current?.click()}
                  className="md:hidden min-h-[44px] px-4 inline-flex items-center gap-2 rounded-lg border text-sm font-medium disabled:opacity-50 border-indigo-300 text-indigo-600 dark:border-indigo-700 dark:text-indigo-300"
                >
                  <Camera className="w-4 h-4" /> Tirar foto
                </button>
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={onUpload}
                  disabled={uploading}
                  className="hidden"
                  aria-label="Fotografar o voucher"
                />
                <label
                  className={`inline-flex items-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg text-white text-sm font-medium cursor-pointer transition-all
                              ${uploading ? 'bg-indigo-400 cursor-wait' : 'bg-indigo-600 hover:bg-indigo-700 shadow-lg shadow-indigo-500/25'}`}
                >
                  <UploadCloud className="w-4 h-4" />
                  {uploading ? 'Enviando…' : 'Selecionar arquivo'}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/pdf,image/png,image/jpeg,image/webp"
                    onChange={onUpload}
                    disabled={uploading}
                    className="hidden"
                  />
                </label>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  2 a 8 vouchers. Marque qual é ida, interno ou volta. A ordem define o itinerário. Processa em 10–30s.
                </p>
                <div className="flex flex-col gap-2">
                  {multiItems.map((it, idx) => {
                    const isIda = idx === 0; // 1ª linha travada em 'ida'
                    const rowErr = errorIndex === idx;
                    return (
                      <div
                        key={it.id}
                        className={`flex items-center gap-2 flex-wrap p-2 rounded-lg border ${rowErr ? 'border-red-400 bg-red-50 dark:bg-red-900/20' : 'border-slate-200 dark:border-slate-700/60'}`}
                      >
                        <span className="text-[11px] font-mono text-slate-400 w-5 text-center">{idx + 1}</span>
                        <input
                          type="file"
                          accept="application/pdf,image/png,image/jpeg,image/webp"
                          onChange={(e) => setMultiItemFile(it.id, e.target.files?.[0] || null)}
                          disabled={combining}
                          className="text-xs text-slate-700 dark:text-slate-300 flex-1 min-w-[160px] min-h-[44px] md:min-h-0"
                        />
                        <select
                          value={isIda ? 'ida' : it.role}
                          onChange={(e) => setMultiItemRole(it.id, e.target.value)}
                          disabled={combining || isIda}
                          className={inputCls + ' !w-auto !py-2.5 md:!py-1 text-xs'}
                          title={isIda ? 'A primeira linha é sempre a ida' : 'Tipo do voucher'}
                        >
                          {isIda ? (
                            <option value="ida">Ida</option>
                          ) : (
                            <>
                              <option value="interno">Interno</option>
                              <option value="volta" disabled={multiHasVolta && it.role !== 'volta'}>Volta</option>
                            </>
                          )}
                        </select>
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => moveMultiItem(it.id, -1)} disabled={combining || idx === 0}
                            className="p-3.5 md:p-1 rounded text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer" title="Subir">
                            <ChevronUp className="w-4 h-4" />
                          </button>
                          <button type="button" onClick={() => moveMultiItem(it.id, 1)} disabled={combining || idx === multiItems.length - 1}
                            className="p-3.5 md:p-1 rounded text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer" title="Descer">
                            <ChevronDown className="w-4 h-4" />
                          </button>
                          {!isIda && (
                            <button type="button" onClick={() => removeMultiItem(it.id)} disabled={combining}
                              className="p-3.5 md:p-1 rounded text-slate-400 hover:text-red-600 cursor-pointer" title="Remover">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <button
                    type="button"
                    onClick={addMultiItem}
                    disabled={combining || multiItems.length >= 8}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] md:min-h-0 rounded-lg text-xs font-medium border border-indigo-300 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/20 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Adicionar voucher
                  </button>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {multiItems.length} arquivo{multiItems.length !== 1 ? 's' : ''} · {multiItems.filter(i => i.role === 'interno').length} interno(s) · volta: {multiHasVolta ? 'sim' : 'não'}
                  </span>
                  <button
                    type="button"
                    onClick={onCombineUpload}
                    disabled={!multiValid || combining}
                    className={`inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg text-white text-sm font-medium transition-all
                                ${(!multiValid || combining)
                                  ? 'bg-indigo-300 cursor-not-allowed'
                                  : 'bg-indigo-600 hover:bg-indigo-700 shadow-lg shadow-indigo-500/25 cursor-pointer'}`}
                  >
                    <UploadCloud className="w-4 h-4" />
                    {combining ? 'Processando…' : 'Combinar e gerar voucher'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Lista */}
        <div className={sectionCls}>
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
              <FileText className="w-4 h-4" /> Vouchers ({list.length})
              {privacyOn && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/60 px-2 py-0.5 rounded-full ml-1">
                  <EyeOff className="w-3 h-3" /> Dados ocultados
                </span>
              )}
            </h3>
            <button
              onClick={refresh}
              className="p-3.5 md:p-1.5 -my-2 md:my-0 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-white transition-colors cursor-pointer"
              title="Atualizar"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
          {list.length === 0 ? (
            <EmptyState
              icon={Ticket}
              title="Nenhum voucher emitido ainda"
              description="Envie o PDF ou cole o print da confirmação de voo acima para que a inteligência artificial leia os trechos e gere o itinerário VIP."
              hint="Dica: você também pode colar imagens direto da área de transferência (Ctrl+V)."
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[460px] overflow-y-auto pr-1">
              {list.map(v => (
                <VoucherBoardingCard
                  key={v.id}
                  voucher={v}
                  isSelected={selectedId === v.id}
                  onClick={() => select(v.id)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Editor */}
        {loading && (
          <div className={sectionCls}>
            <p className="text-sm text-slate-500 dark:text-slate-400">Carregando voucher…</p>
          </div>
        )}

        {current && !loading && (
          <form onSubmit={handleSubmit(onSave)} className="space-y-4">
            <div className={sectionCls}>
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-semibold text-slate-800 dark:text-slate-200 text-sm">Reserva</h4>
                {privacyOn && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/60 px-2 py-0.5 rounded-full">
                    <EyeOff className="w-3 h-3" /> Modo privacidade ativo
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Localizador</label>
                  <input
                    {...register('reservation.locator')}
                    type={privacyOn ? 'password' : 'text'}
                    className={`${inputCls} ${privacyOn ? 'tracking-widest font-mono' : ''}`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Status</label>
                  <input {...register('reservation.status')} className={inputCls} />
                </div>
              </div>
            </div>

            <div className={sectionCls}>
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-semibold text-slate-800 dark:text-slate-200 text-sm">Passageiros</h4>
                <div className="flex items-center gap-2">
                  {privacyOn && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/60 px-2 py-0.5 rounded-full">
                      <EyeOff className="w-3 h-3" /> Nomes ocultados
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => passengers.append({ order: passengers.fields.length + 1, name: '', type: 'adulto' })}
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 min-h-[44px] md:min-h-0 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> adicionar
                  </button>
                </div>
              </div>
              {passengers.fields.length === 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">Nenhum passageiro.</p>
              )}
              <div className="space-y-2">
                {passengers.fields.map((f, i) => (
                  <div key={f.id} className="flex flex-wrap md:flex-nowrap gap-2 items-center">
                    <input
                      {...register(`passengers.${i}.order`, { valueAsNumber: true })}
                      type="number"
                      className={`${inputCls} w-16`}
                    />
                    <input
                      {...register(`passengers.${i}.name`)}
                      type={privacyOn ? 'password' : 'text'}
                      className={`${inputCls} flex-1 min-w-[10rem] md:min-w-[auto] ${privacyOn ? 'tracking-wider font-mono' : ''}`}
                      placeholder={privacyOn ? '••••••••' : 'Nome completo'}
                    />
                    <select {...register(`passengers.${i}.type`)} className={`${inputCls} w-32`}>
                      <option value="adulto">adulto</option>
                      <option value="crianca">criança</option>
                      <option value="bebe">bebê</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => passengers.remove(i)}
                      className="p-3.5 md:p-2 rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/30 cursor-pointer"
                      title="Remover"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className={sectionCls}>
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-semibold text-slate-800 dark:text-slate-200 text-sm">Trechos</h4>
                <button
                  type="button"
                  onClick={() => trips.append({
                    direction: 'ida', dateLabel: '', flightNumber: '',
                    departure: { airport: '', datetime: '' },
                    arrival: { airport: '', datetime: '' },
                  })}
                  className="inline-flex items-center gap-1 text-xs px-2 py-1 min-h-[44px] md:min-h-0 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> adicionar
                </button>
              </div>
              {trips.fields.length === 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">Nenhum trecho.</p>
              )}
              <div className="space-y-3">
                {trips.fields.map((f, i) => (
                  <div key={f.id} className="border border-slate-200 dark:border-slate-700/60 rounded-lg p-3 space-y-2">
                    <div className="flex flex-wrap md:flex-nowrap gap-2 items-center">
                      <select {...register(`trips.${i}.direction`)} className={`${inputCls} w-28`}>
                        <option value="ida">ida</option>
                        <option value="volta">volta</option>
                        <option value="multi">multi</option>
                      </select>
                      <input {...register(`trips.${i}.dateLabel`)} className={`${inputCls} flex-1 min-w-[8rem] md:min-w-[auto]`} placeholder="12 SET 2026" />
                      <input {...register(`trips.${i}.flightNumber`)} className={`${inputCls} w-28`} placeholder="AD 4001" />
                      <button
                        type="button"
                        onClick={() => trips.remove(i)}
                        className="p-3.5 md:p-2 rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/30 cursor-pointer"
                        title="Remover trecho"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <div>
                        <label className={labelCls}>Origem (IATA)</label>
                        <input {...register(`trips.${i}.departure.airport`)} className={inputCls} placeholder="GRU" />
                      </div>
                      <div>
                        <label className={labelCls}>Embarque (ISO)</label>
                        <input {...register(`trips.${i}.departure.datetime`)} className={inputCls} placeholder="2026-09-12T08:30:00" />
                      </div>
                      <div>
                        <label className={labelCls}>Destino (IATA)</label>
                        <input {...register(`trips.${i}.arrival.airport`)} className={inputCls} placeholder="REC" />
                      </div>
                      <div>
                        <label className={labelCls}>Chegada (ISO)</label>
                        <input {...register(`trips.${i}.arrival.datetime`)} className={inputCls} placeholder="2026-09-12T11:45:00" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 items-center">
              <select
                value={current.templateStyle || 'institucional'}
                onChange={e => changeTemplate(e.target.value)}
                className={`${inputCls} w-auto`}
                title="Modelo do voucher"
              >
                <option value="institucional">Modelo institucional</option>
                <option value="compacto">Modelo compacto</option>
              </select>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium shadow-lg shadow-indigo-500/25 cursor-pointer transition-all"
              >
                <Save className="w-4 h-4" /> Salvar
              </button>
              <button
                type="button"
                onClick={() => handleExportDownload('pdf')}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium shadow-lg shadow-emerald-500/25 cursor-pointer transition-all"
                title="Baixar PDF oficial com alta resolução"
              >
                <Download className="w-4 h-4" /> PDF
              </button>
              <button
                type="button"
                onClick={() => handleExportDownload('png')}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium shadow-lg shadow-teal-500/25 cursor-pointer transition-all"
                title="Baixar imagem PNG de alta nitidez"
              >
                <Download className="w-4 h-4" /> PNG
              </button>
              <button
                type="button"
                onClick={handleCopyLink}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-sm font-medium shadow-md cursor-pointer transition-all"
                title="Copiar link público do itinerário para o cliente"
              >
                {copiedLink ? <Check className="w-4 h-4 text-emerald-400" /> : <Link2 className="w-4 h-4" />}
                {copiedLink ? 'Copiado!' : 'Copiar link'}
              </button>
              <button
                type="button"
                onClick={() => setWhatsAppModalOpen(true)}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium shadow-lg shadow-emerald-500/25 cursor-pointer transition-all"
                title="Gerar e personalizar mensagem formatada para WhatsApp"
              >
                <MessageCircle className="w-4 h-4" /> WhatsApp
              </button>
              <button
                type="button"
                onClick={() => setEmailModalOpen(true)}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium shadow-lg shadow-indigo-500/25 cursor-pointer transition-all ml-auto"
              >
                <Mail className="w-4 h-4" /> Enviar por e-mail
              </button>
              <button
                type="button"
                onClick={onDelete}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] md:min-h-0 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium shadow-lg shadow-rose-500/25 cursor-pointer transition-all"
              >
                <Trash2 className="w-4 h-4" /> Excluir
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Coluna direita: preview */}
      <div className="lg:w-1/2 min-w-0">
        <div className="sticky top-4 h-[70vh] md:h-[calc(100vh-180px)] rounded-xl border border-slate-200 dark:border-slate-700/60 overflow-hidden bg-slate-100 dark:bg-slate-900/40">
          {selectedId ? (
            <iframe
              ref={iframeRef}
              src={`/voucher-preview/${selectedId}${privacyOn ? '?privacy=1' : ''}`}
              className="w-full h-full border-0"
              title="Preview do voucher"
            />
          ) : (
            <div className="h-full flex items-center justify-center p-4 min-h-[360px]">
              <EmptyState
                icon={Ticket}
                title="Selecione um voucher"
                description="Escolha um voucher na lista ao lado para ver o preview detalhado, emitir o PDF oficial, compartilhar no WhatsApp ou enviar por e-mail."
                hint="Ou envie um novo voucher em PDF ou imagem no painel ao lado."
                className="w-full max-w-md my-auto"
              />
            </div>
          )}
        </div>
      </div>

      {emailModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-stretch md:items-center justify-center z-50 p-0 md:p-4" onClick={() => !sendingEmail && setEmailModalOpen(false)}>
          <div className="bg-white dark:bg-slate-800 rounded-none md:rounded-lg shadow-xl max-w-lg w-full h-[100dvh] md:h-auto overflow-y-auto p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 mb-4">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Enviar voucher por e-mail</h3>
              <button
                type="button"
                onClick={() => !sendingEmail && setEmailModalOpen(false)}
                aria-label="Fechar"
                className="md:hidden -mt-2 -mr-3 p-3 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-sm text-slate-700 dark:text-slate-300 mb-1">Destinatários</label>
                <input
                  type="text"
                  value={emailRecipients}
                  onChange={e => setEmailRecipients(e.target.value)}
                  placeholder="cliente@exemplo.com, outro@exemplo.com"
                  disabled={sendingEmail}
                  className="w-full px-3 py-2.5 md:py-2 border border-slate-300 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100 rounded text-sm"
                />
                <p className="text-xs text-slate-500 mt-1">Múltiplos e-mails separados por vírgula.</p>
              </div>
              <div>
                <label className="block text-sm text-slate-700 dark:text-slate-300 mb-1">Mensagem personalizada (opcional)</label>
                <textarea
                  value={emailMessage}
                  onChange={e => setEmailMessage(e.target.value)}
                  placeholder="Olá! Segue o voucher conforme combinado…"
                  rows={5}
                  disabled={sendingEmail}
                  className="w-full px-3 py-2.5 md:py-2 border border-slate-300 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100 rounded text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 sticky bottom-0 md:static bg-white dark:bg-slate-800 -mx-6 px-6 md:mx-0 md:px-0 pb-4 md:pb-0 border-t border-slate-200 dark:border-slate-700 md:border-t-0">
                <button
                  type="button"
                  onClick={() => setEmailModalOpen(false)}
                  disabled={sendingEmail}
                  className="px-4 py-2 min-h-[44px] md:min-h-0 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded"
                >Cancelar</button>
                <button
                  type="button"
                  onClick={handleSendEmail}
                  disabled={sendingEmail || !emailRecipients.trim()}
                  className="px-4 py-2 min-h-[44px] md:min-h-0 text-sm bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >{sendingEmail ? 'Enviando…' : 'Enviar'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Gerador de Mensagem WhatsApp */}
      <WhatsAppMessageModal
        isOpen={whatsAppModalOpen}
        onClose={() => setWhatsAppModalOpen(false)}
        voucher={current}
        itinerarioUrl={itinerarioUrl}
        showToast={showToast}
      />

      {/* Indicador de Carregamento Inteligente (IA e Geração de PDF) */}
      <SmartProcessingModal {...smartProgress} />
    </div>
  );
}
