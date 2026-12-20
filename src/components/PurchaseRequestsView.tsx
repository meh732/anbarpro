import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { PurchaseRequest, PurchaseRequestStatus } from '../types';
import { 
  FileCheck, Plus, CheckCircle2, ShoppingCart, 
  Clock, AlertTriangle, ArrowDown, X, Pencil, Trash2, Printer, Eye 
} from 'lucide-react';
import { OfficialDocumentViewerModal, OfficialDocData } from './OfficialDocumentViewerModal';

export const PurchaseRequestsView: React.FC = () => {
  const { 
    purchaseRequests, items, inventory, warehouses, currentUser, companyName,
    createPurchaseRequest, updatePurchaseRequest, updatePurchaseRequestStatus, deletePurchaseRequest,
    hasActionPermission, setActiveTab
  } = useApp();

  const canAdd = hasActionPermission('add');
  const canEdit = hasActionPermission('edit');
  const canDelete = hasActionPermission('delete');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingReq, setEditingReq] = useState<PurchaseRequest | null>(null);
  const [confirmDeleteReq, setConfirmDeleteReq] = useState<PurchaseRequest | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showToast = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(prev => (prev?.text === text ? null : prev)), 4000);
  };

  const generateNextRequestNumber = () => {
    const existingNums = new Set(purchaseRequests.map(r => r.requestNumber.trim()));
    const year = new Date().toLocaleDateString('fa-IR').split('/')[0].replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 1776)) || '1404';
    let seq = purchaseRequests.length + 1;
    let candidate = `REQ-${year}-${String(seq).padStart(3, '0')}`;
    while (existingNums.has(candidate)) {
      seq++;
      candidate = `REQ-${year}-${String(seq).padStart(3, '0')}`;
    }
    return candidate;
  };

  // Official Document Modal
  const [activeOfficialDoc, setActiveOfficialDoc] = useState<OfficialDocData | null>(null);

  // Form State
  const [requestNumber, setRequestNumber] = useState('');
  const [requestingUnit, setRequestingUnit] = useState('واحد خط مونتاژ و SMD');
  const [urgency, setUrgency] = useState<'Normal' | 'High' | 'Immediate'>('Normal');
  const [status, setStatus] = useState<PurchaseRequestStatus>('Pending');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [reqItems, setReqItems] = useState<{ itemId: string; quantity: number; reason: string }[]>([
    { itemId: items[0]?.id || '', quantity: 1, reason: 'کسر قطعه در پروژه جاری' }
  ]);

  const statusBadges: Record<PurchaseRequestStatus, { label: string; style: string }> = {
    Pending: { label: 'در انتظار بررسی انبار', style: 'bg-amber-50 text-amber-700 border-amber-200' },
    Approved_InStock: { label: 'موجود در انبار (آماده تحویل)', style: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    Purchase_Needed: { label: 'ارجاع به واحد خرید (خارجی)', style: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
    Manufacturing_Needed: { label: 'ارجاع به برنامه تولید', style: 'bg-purple-50 text-purple-700 border-purple-200' },
    Fulfilled: { label: 'تحویل داده شده', style: 'bg-slate-100 text-slate-700 border-slate-200' },
    Rejected: { label: 'رد شده', style: 'bg-rose-50 text-rose-700 border-rose-200' },
  };

  const handleOpenOfficialDoc = (req: PurchaseRequest) => {
    const docData: OfficialDocData = {
      type: 'PURCHASE_REQUEST',
      docNumber: req.requestNumber,
      date: req.date,
      status: statusBadges[req.status]?.label || req.status,
      partyName: req.requestingUnit,
      requesterName: req.requesterName || 'کارشناس متقاضی',
      issuerName: 'واحد مهندسی و برنامه‌ریزی',
      urgency: req.urgency === 'Immediate' ? 'خیلی فوری (توقف خط)' : req.urgency === 'High' ? 'فوری' : 'عادی',
      notes: req.notes || 'درخواست رسمی تامین قطعات از موجودی انبار یا واحد خرید خارجی',
      items: req.items.map(it => {
        const itemObj = items.find(i => i.id === it.itemId || i.code === it.itemId);
        return {
          itemId: it.itemId,
          itemCode: itemObj?.code || it.itemId,
          itemName: itemObj?.name || 'کالای درخواستی',
          unit: itemObj?.unit || 'عدد',
          quantity: it.quantity,
          unitPrice: itemObj?.unitPrice || 0,
          reason: it.reason || 'تامین خط تولید',
        };
      }),
    };
    setActiveOfficialDoc(docData);
  };

  const handleOpenNew = () => {
    setEditingReq(null);
    setFormError(null);
    setRequestNumber(generateNextRequestNumber());
    setRequestingUnit('واحد خط مونتاژ و SMD');
    setUrgency('Normal');
    setStatus('Pending');
    setNotes('');
    setReqItems([{ itemId: items[0]?.id || '', quantity: 1, reason: 'کسر قطعه در پروژه جاری' }]);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (req: PurchaseRequest, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingReq(req);
    setFormError(null);
    setRequestNumber(req.requestNumber);
    setRequestingUnit(req.requestingUnit);
    setUrgency(req.urgency);
    setStatus(req.status);
    setNotes(req.notes || '');
    setReqItems(req.items.map(it => ({ ...it })));
    setIsModalOpen(true);
  };

  const handleDelete = (req: PurchaseRequest, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setConfirmDeleteReq(req);
  };

  const handleConfirmDelete = () => {
    if (!confirmDeleteReq) return;
    deletePurchaseRequest(confirmDeleteReq.id);
    showToast('success', `درخواست کالا "${confirmDeleteReq.requestNumber}" حذف شد.`);
    setConfirmDeleteReq(null);
  };

  const handleAddReqRow = () => {
    setReqItems(prev => [...prev, { itemId: items[0]?.id || '', quantity: 1, reason: '' }]);
  };

  const handleRemoveReqRow = (index: number) => {
    if (reqItems.length <= 1) return;
    setReqItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedNum = requestNumber.trim();
    if (!trimmedNum) {
      setFormError('شماره درخواست نمی‌تواند خالی باشد.');
      return;
    }

    const duplicate = purchaseRequests.some(
      r => r.requestNumber.trim().toLowerCase() === trimmedNum.toLowerCase() && r.id !== editingReq?.id
    );
    if (duplicate) {
      setFormError(`شماره درخواست «${trimmedNum}» قبلاً ثبت شده است.`);
      return;
    }

    const validItems = reqItems.filter(it => it.itemId && Number(it.quantity) > 0);
    if (validItems.length === 0) {
      setFormError('حداقل یک قلم کالا با تعداد مثبت وارد کنید.');
      return;
    }
    if (validItems.length !== reqItems.length) {
      setFormError('همه ردیف‌های کالا باید دارای نام کالا و تعداد بزرگ‌تر از صفر باشند.');
      return;
    }

    if (editingReq) {
      updatePurchaseRequest(editingReq.id, {
        requestNumber: trimmedNum,
        requestingUnit: requestingUnit.trim(),
        urgency,
        status,
        items: validItems,
        notes,
      });
      showToast('success', `درخواست کالا "${trimmedNum}" با موفقیت به‌روزرسانی شد.`);
    } else {
      createPurchaseRequest({
        requestNumber: trimmedNum,
        date: new Date().toLocaleDateString('fa-IR'),
        requestingUnit: requestingUnit.trim(),
        requesterName: currentUser.fullName,
        urgency,
        status: 'Pending',
        items: validItems,
        notes,
      });
      showToast('success', `درخواست کالا "${trimmedNum}" ثبت شد و جهت بررسی موجودی انبار ارسال گردید.`);
    }
    setIsModalOpen(false);
  };

  return (
    <div className="space-y-5 animate-fadeIn">
      {/* Non-blocking Toast Banner */}
      {toast && (
        <div
          className={`fixed bottom-20 sm:bottom-6 left-4 right-4 sm:left-6 sm:right-auto sm:max-w-md z-50 px-4 py-3 rounded-xl border shadow-lg text-xs font-bold flex items-center justify-between gap-3 ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="text-current opacity-70 hover:opacity-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-xl border border-slate-200 shadow-2xs">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <FileCheck className="w-5 h-5 text-[#1e3a5f]" />
            درخواست‌های داخلی کالا و ارجاع به واحد خرید
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            روند کاری: ثبت درخواست سرشیفت ➔ بررسی موجودی انبار ➔ تحویل/حواله یا ارجاع به سفارش خرید
          </p>
        </div>

        {canAdd && (
          <button
            onClick={handleOpenNew}
            className="px-4 py-2 bg-[#1e3a5f] hover:bg-[#162d4a] text-white font-semibold rounded-lg text-xs flex items-center justify-center gap-2 transition-colors shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            ثبت درخواست کالا / قطعه
          </button>
        )}
      </div>

      {/* Requests Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs text-slate-700">
            <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
              <tr>
                <th className="whitespace-nowrap p-3.5">شماره درخواست</th>
                <th className="whitespace-nowrap p-3.5">تاریخ</th>
                <th className="whitespace-nowrap p-3.5">واحد درخواست‌کننده</th>
                <th className="whitespace-nowrap p-3.5">درخواست‌کننده</th>
                <th className="whitespace-nowrap p-3.5">اقلام و دلایل</th>
                <th className="whitespace-nowrap p-3.5">اولویـت</th>
                <th className="whitespace-nowrap p-3.5">وضعیت گردش</th>
                <th className="whitespace-nowrap p-3.5 text-center">مشاهده و چاپ فرم</th>
                <th className="whitespace-nowrap p-3.5 text-center">اقدام مدیریت انبار / خرید</th>
                <th className="whitespace-nowrap p-3.5 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {purchaseRequests.length === 0 ? (
                <tr>
                  <td colSpan={10} className="p-8 text-center text-slate-400">
                    هیچ درخواستی ثبت نشده است.
                  </td>
                </tr>
              ) : (
                purchaseRequests.map(req => {
                  const badge = statusBadges[req.status];
                  return (
                    <tr 
                      key={req.id} 
                      onClick={() => handleOpenOfficialDoc(req)}
                      className="hover:bg-indigo-50/40 transition-colors cursor-pointer"
                    >
                      <td className="whitespace-nowrap p-3.5 font-mono font-bold text-indigo-600 flex items-center gap-1.5">
                        <Eye className="w-3.5 h-3.5 text-slate-400" />
                        {req.requestNumber}
                      </td>
                      <td className="whitespace-nowrap p-3.5 font-mono text-slate-500">{req.date}</td>
                      <td className="whitespace-nowrap p-3.5 font-bold text-slate-800">{req.requestingUnit}</td>
                      <td className="whitespace-nowrap p-3.5 text-slate-600">{req.requesterName}</td>
                      <td className="whitespace-nowrap p-3.5">
                        {req.items.map((it, i) => {
                          const itemObj = items.find(x => x.id === it.itemId || x.code === it.itemId);
                          const totalQtyInWh = inventory.filter(x => x.itemId === it.itemId || (itemObj && x.itemId === itemObj.code)).reduce((s, c) => s + c.quantity, 0);
                          return (
                            <div key={i} className="text-[11px] mb-1">
                              <span className="font-bold text-slate-800">{itemObj?.name || it.itemId}: </span>
                              <strong className="text-indigo-600 font-mono">{it.quantity} {itemObj?.unit || 'عدد'}</strong>
                              <span className="text-[10px] text-slate-400 mr-2">(موجودی کل انبارها: {totalQtyInWh})</span>
                            </div>
                          );
                        })}
                      </td>
                      <td className="whitespace-nowrap p-3.5">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                          req.urgency === 'Immediate' ? 'bg-rose-50 text-rose-700 border border-rose-200' :
                          req.urgency === 'High' ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                          'bg-slate-100 text-slate-600 border border-slate-200'
                        }`}>
                          {req.urgency === 'Immediate' ? 'فوری / توقف خط' : req.urgency === 'High' ? 'بالا' : 'عادی'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap p-3.5">
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-semibold border ${badge.style}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => handleOpenOfficialDoc(req)}
                          className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg border border-indigo-300 shadow-2xs text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                          title="مشاهده و چاپ فرم رسمی درخواست کالا"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>چاپ فرم</span>
                        </button>
                      </td>
                      <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {req.status === 'Pending' && (
                            canEdit ? (
                              <>
                                <button
                                  onClick={() => updatePurchaseRequestStatus(req.id, 'Approved_InStock')}
                                  className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded text-[10px] shadow-2xs"
                                  title="تایید و تخصیص از موجودی انبار"
                                >
                                  تحویل از انبار
                                </button>
                                <button
                                  onClick={() => updatePurchaseRequestStatus(req.id, 'Purchase_Needed')}
                                  className="px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded text-[10px] shadow-2xs"
                                  title="عدم موجودی کافی - ارجاع به واحد خرید"
                                >
                                  ارجاع به خرید
                                </button>
                              </>
                            ) : (
                              <span className="text-[10px] text-slate-400">فاقد دسترسی ویرایش</span>
                            )
                          )}
                          {req.status === 'Approved_InStock' && (
                            <div className="flex flex-wrap items-center justify-center gap-1">
                              <button
                                onClick={() => setActiveTab('stock_movement')}
                                className="px-2 py-1 bg-[#1e3a5f] hover:bg-[#162d4a] text-white rounded text-[10px] font-semibold cursor-pointer"
                                title="رفتن به صفحه ثبت حواله خروج انبار"
                              >
                                صدور حواله
                              </button>
                              <button
                                onClick={() => setActiveTab('transfers')}
                                className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded text-[10px] font-semibold cursor-pointer"
                                title="رفتن به انتقال بین انبارها"
                              >
                                انتقال
                              </button>
                              {canEdit && (
                                <button
                                  onClick={() => updatePurchaseRequestStatus(req.id, 'Fulfilled')}
                                  className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded text-[10px] font-semibold border border-emerald-200 cursor-pointer"
                                >
                                  تحویل نهایی
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                        {(canEdit || canDelete) ? (
                          <div className="flex items-center justify-center gap-1">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={(e) => handleOpenEdit(req, e)}
                                className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                                title="ویرایش درخواست"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                onClick={(e) => handleDelete(req, e)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                                title="حذف درخواست"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[10px]">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>


      {/* Modal New / Edit Request */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl shadow-xl overflow-hidden flex flex-col">
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-bold text-sm text-indigo-600 flex items-center gap-2">
                <FileCheck className="w-4 h-4" />
                {editingReq ? `ویرایش درخواست کالا (${editingReq.requestNumber})` : 'ثبت فرم درخواست کالا / قطعه جدید'}
              </h3>
              <button onClick={() => setIsModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4">
              {formError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">شماره درخواست</label>
                  <input
                    type="text"
                    required
                    value={requestNumber}
                    onChange={(e) => setRequestNumber(e.target.value)}
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800 focus:bg-white focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">واحد درخواست‌کننده</label>
                  <input
                    type="text"
                    required
                    value={requestingUnit}
                    onChange={(e) => setRequestingUnit(e.target.value)}
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:bg-white focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">درخواست‌کننده</label>
                  <input
                    type="text"
                    disabled
                    value={currentUser.fullName}
                    className="w-full px-3 py-1.5 bg-slate-100 border border-slate-200 rounded-lg text-xs text-slate-500 font-medium"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">اولویت درخواست</label>
                  <select
                    value={urgency}
                    onChange={(e) => setUrgency(e.target.value as any)}
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:bg-white focus:border-indigo-500"
                  >
                    <option value="Normal">عادی</option>
                    <option value="High">بالا</option>
                    <option value="Immediate">فوری / احتمال توقف خط</option>
                  </select>
                </div>
              </div>

              {/* Items */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-slate-700">اقلام مورد نیاز:</label>
                  <button
                    type="button"
                    onClick={handleAddReqRow}
                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-[#1e3a5f] border border-slate-200 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    افزودن ردیف کالا
                  </button>
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {reqItems.map((it, idx) => (
                    <div key={idx} className="flex flex-col sm:flex-row gap-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                      <select
                        value={it.itemId}
                        onChange={(e) => {
                          const copy = [...reqItems];
                          copy[idx] = { ...copy[idx], itemId: e.target.value };
                          setReqItems(copy);
                        }}
                        className="flex-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded text-xs text-slate-800"
                      >
                        {items.map(i => (
                          <option key={i.id} value={i.id}>{i.name} ({i.code})</option>
                        ))}
                      </select>

                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          required
                          value={it.quantity}
                          onChange={(e) => {
                            const copy = [...reqItems];
                            copy[idx] = { ...copy[idx], quantity: Number(e.target.value) };
                            setReqItems(copy);
                          }}
                          className="w-20 px-2 py-1.5 bg-white border border-slate-200 rounded text-xs text-slate-800 font-mono tabular-nums text-center"
                          placeholder="تعداد"
                        />

                        <input
                          type="text"
                          value={it.reason || ''}
                          onChange={(e) => {
                            const copy = [...reqItems];
                            copy[idx] = { ...copy[idx], reason: e.target.value };
                            setReqItems(copy);
                          }}
                          className="flex-1 sm:w-36 px-2 py-1.5 bg-white border border-slate-200 rounded text-xs text-slate-700"
                          placeholder="دلیل نیاز"
                        />

                        {reqItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveReqRow(idx)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                            title="حذف ردیف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">توضیحات و دلیل درخواست</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="علت درخواست یا شماره پروژه مربوطه"
                  className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:bg-white focus:border-indigo-500"
                ></textarea>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs hover:bg-slate-200 font-medium"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl text-xs shadow-2xs"
                >
                  {editingReq ? 'ذخیره تغییرات درخواست' : 'ارسال درخواست'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inline Delete Confirmation Modal */}
      {confirmDeleteReq && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-sm shadow-xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-50 text-rose-600 border border-rose-200">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-bold text-sm text-slate-900">تایید حذف درخواست کالا</h3>
                <p className="text-xs text-slate-600 mt-1">
                  آیا از حذف درخواست «<span className="font-mono font-bold">{confirmDeleteReq.requestNumber}</span>» اطمینان دارید؟
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmDeleteReq(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                بله، حذف شود
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Official Printable Document Viewer Modal */}
      {activeOfficialDoc && (
        <OfficialDocumentViewerModal
          doc={activeOfficialDoc}
          allItems={items}
          allWarehouses={warehouses}
          companyName={companyName}
          onClose={() => setActiveOfficialDoc(null)}
        />
      )}
    </div>
  );
};

