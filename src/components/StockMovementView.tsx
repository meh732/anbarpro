import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { StockInType, StockOutType, StockInDoc, StockOutDoc } from '../types';
import { 
  ArrowDownUp, ArrowDownLeft, ArrowUpRight, Plus, 
  Search, Printer, CheckCircle2, FileText, Trash2, Pencil, X, Eye, Hash,
  FileSpreadsheet, Download, CheckSquare, Square, QrCode, AlertTriangle, Clock, Check
} from 'lucide-react';
import { OfficialDocumentViewerModal, OfficialDocData } from './OfficialDocumentViewerModal';
import { StockMovementExcelImportModal } from './StockMovementExcelImportModal';
import { generateStockMovementItemsTemplate } from '../utils/excelUtils';
import { matchesStockDocument } from '../utils/searchEngine';
import { toEnglishDigits } from '../utils/security';
import { buildItemLookupIndexes, findItemFast } from '../utils/barcodeIndex';
import { useDebouncedValue, usePaginatedList } from '../hooks/usePerformanceList';
import { PaginationBar } from './PaginationBar';

export const StockMovementView: React.FC = () => {
  const { 
    stockInDocs, stockOutDocs, warehouses, items, inventory, currentUser, companyName,
    createStockInDoc, updateStockInDoc, deleteStockInDoc,
    createStockOutDoc, updateStockOutDoc, deleteStockOutDoc,
    getItemQuantityInWarehouse
  } = useApp();

  const [activeSubTab, setActiveSubTab] = useState<'IN' | 'OUT'>('IN');
  const [isDocModalOpen, setIsDocModalOpen] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');
  const [editingInDoc, setEditingInDoc] = useState<StockInDoc | null>(null);
  const [editingOutDoc, setEditingOutDoc] = useState<StockOutDoc | null>(null);
  const [toastMsg, setToastMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<{ type: 'IN' | 'OUT'; id: string; docNumber: string } | null>(null);
  const [quickScanInput, setQuickScanInput] = useState('');
  const quickScanRef = useRef<HTMLInputElement>(null);

  const showToast = (type: 'success' | 'error' | 'info', text: string) => {
    setToastMsg({ type, text });
    window.setTimeout(() => {
      setToastMsg(prev => (prev && prev.text === text ? null : prev));
    }, 4500);
  };

  // Official Printable Document Modal State
  const [activeOfficialDoc, setActiveOfficialDoc] = useState<OfficialDocData | null>(null);

  // Excel Bulk Import Modal State
  const [isExcelImportOpen, setIsExcelImportOpen] = useState(false);
  const [excelDocType, setExcelDocType] = useState<'IN' | 'OUT'>('IN');
  const [excelImportMode, setExcelImportMode] = useState<'apply_to_form' | 'create_new_doc'>('create_new_doc');

  // Form State for new Document
  const [docType, setDocType] = useState<'IN' | 'OUT'>('IN');
  const [docNumber, setDocNumber] = useState('');
  const [docDate, setDocDate] = useState(new Date().toLocaleDateString('fa-IR'));
  const [partyName, setPartyName] = useState(''); // supplier or recipient
  const [selectedWarehouseId, setSelectedWarehouseId] = useState(warehouses[0]?.id || 'wh-raw');
  const [movementType, setMovementType] = useState<string>('Purchase');
  const [docNotes, setDocNotes] = useState('');

  const [docStatus, setDocStatus] = useState<'Confirmed' | 'Draft'>('Confirmed');

  // Keep selectedWarehouseId synced once warehouses load
  useEffect(() => {
    if (warehouses.length > 0 && !warehouses.some(w => w.id === selectedWarehouseId)) {
      setSelectedWarehouseId(warehouses[0].id);
    }
  }, [warehouses, selectedWarehouseId]);

  // Document Item lines - default quantity is strictly 1 (NOT 100)
  const [docItems, setDocItems] = useState<{ itemId: string; quantity: number; unitPrice: number; notes: string }[]>([
    { itemId: items[0]?.id || '', quantity: 1, unitPrice: items[0]?.unitPrice || 0, notes: '' }
  ]);

  // Selected item row indices for batch deletion inside document modal
  const [selectedDocItemIndices, setSelectedDocItemIndices] = useState<number[]>([]);

  const stockInTypeLabels: Record<StockInType, string> = {
    Purchase: 'خرید جدید',
    ProductionReturn: 'برگشت از تولید',
    CustomerReturn: 'برگشت از مشتری',
    TransferIn: 'انتقال ورودی',
    StockAdjustment: 'اصلاح موجودی (افزایشی)',
    OpeningBalance: 'موجودی اول دوره (سند افتتاحیه)',
  };

  const stockOutTypeLabels: Record<StockOutType, string> = {
    ProjectConsumption: 'مصرف در پروژه',
    TransferOut: 'انتقال خروجی',
    Sale: 'فروش محصول',
    Scrap: 'ضایعات و سوخته',
    StockAdjustment: 'اصلاح موجودی (کاهشی)',
    ClosingBalance: 'بستن سال مالی (سند اختتامیه)',
  };

  // Fast O(1) item, barcode & warehouse maps for search, quick-scan, and table rendering
  const debouncedSearchFilter = useDebouncedValue(searchFilter, 300);
  const itemLookupIndexes = useMemo(
    () => buildItemLookupIndexes(items, inventory, warehouses),
    [items, inventory, warehouses]
  );
  const itemsMap = itemLookupIndexes.byId;
  const warehousesMap = itemLookupIndexes.warehouseById;

  const filteredStockInDocs = useMemo(() => {
    if (!debouncedSearchFilter.trim()) return stockInDocs;
    return stockInDocs.filter(doc => matchesStockDocument(doc, debouncedSearchFilter, itemsMap, warehousesMap));
  }, [stockInDocs, debouncedSearchFilter, itemsMap, warehousesMap]);

  const filteredStockOutDocs = useMemo(() => {
    if (!debouncedSearchFilter.trim()) return stockOutDocs;
    return stockOutDocs.filter(doc => matchesStockDocument(doc, debouncedSearchFilter, itemsMap, warehousesMap));
  }, [stockOutDocs, debouncedSearchFilter, itemsMap, warehousesMap]);

  const stockInPagination = usePaginatedList(filteredStockInDocs, 50);
  const stockOutPagination = usePaginatedList(filteredStockOutDocs, 50);

  // Open Official Document Viewer for Stock In
  const handleViewOfficialInDoc = (doc: StockInDoc) => {
    const wh = warehouses.find(w => w.id === doc.warehouseId);
    const docData: OfficialDocData = {
      type: 'STOCK_IN',
      docNumber: doc.docNumber,
      date: doc.date,
      status: doc.status === 'Draft' ? 'پیش‌نویس (تایید نشده)' : 'تاییدشده و قطعی',
      partyName: doc.supplier || 'تامین‌کننده معتبر',
      targetWarehouseName: wh?.name || 'انبار مقصد',
      issuerName: doc.registeredBy || 'کارشناس انبار',
      notes: doc.notes || `رسید ورود کالا از نوع ${stockInTypeLabels[doc.entryType]}`,
      items: doc.items.map(it => {
        const itemObj = items.find(i => i.id === it.itemId || i.code === it.itemId);
        return {
          itemId: it.itemId,
          itemCode: itemObj?.code || it.itemId,
          itemName: itemObj?.name || 'قطعه انبار',
          unit: itemObj?.unit || 'عدد',
          quantity: it.quantity,
          unitPrice: it.unitPrice || itemObj?.unitPrice || 0,
          notes: it.notes,
        };
      }),
    };
    setActiveOfficialDoc(docData);
  };

  // Open Official Document Viewer for Stock Out
  const handleViewOfficialOutDoc = (doc: StockOutDoc) => {
    const wh = warehouses.find(w => w.id === doc.warehouseId);
    const docData: OfficialDocData = {
      type: 'STOCK_OUT',
      docNumber: doc.docNumber,
      date: doc.date,
      status: doc.status === 'Draft' ? 'پیش‌نویس (تایید نشده)' : 'تاییدشده و تحویل‌شده',
      partyName: doc.recipient || 'واحد متقاضی / پروژه',
      sourceWarehouseName: wh?.name || 'انبار مبدا',
      issuerName: doc.registeredBy || 'انباردار رسمی',
      notes: doc.notes || `حواله خروج کالا به منظور ${stockOutTypeLabels[doc.exitType]}`,
      items: doc.items.map(it => {
        const itemObj = items.find(i => i.id === it.itemId || i.code === it.itemId);
        return {
          itemId: it.itemId,
          itemCode: itemObj?.code || it.itemId,
          itemName: itemObj?.name || 'کالای خروجی',
          unit: itemObj?.unit || 'عدد',
          quantity: it.quantity,
          unitPrice: itemObj?.unitPrice || 0,
          reason: it.notes,
        };
      }),
    };
    setActiveOfficialDoc(docData);
  };


  const generateUniqueDocNumber = (type: 'IN' | 'OUT') => {
    const year = new Date().getFullYear();
    const prefix = type === 'IN' ? `REC-${year}-` : `ISS-${year}-`;
    const list = type === 'IN' ? stockInDocs : stockOutDocs;
    let maxSeq = 0;
    list.forEach(d => {
      if (d.docNumber && d.docNumber.startsWith(prefix)) {
        const suffix = parseInt(d.docNumber.slice(prefix.length), 10);
        if (Number.isFinite(suffix) && suffix > maxSeq) maxSeq = suffix;
      }
    });
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  };

  const handleOpenNewDoc = (type: 'IN' | 'OUT') => {
    setDocType(type);
    setEditingInDoc(null);
    setEditingOutDoc(null);
    setDocNumber(generateUniqueDocNumber(type));
    setDocDate(new Date().toLocaleDateString('fa-IR'));
    setPartyName(type === 'IN' ? 'شرکت تامین‌کننده قطعات الکترونیک' : 'سالن تولید و مونتاژ شماره ۱');
    setMovementType(type === 'IN' ? 'Purchase' : 'ProjectConsumption');
    setSelectedWarehouseId(warehouses[0]?.id || '');
    setDocStatus('Confirmed');
    setDocNotes('');
    setDocItems([{ itemId: items[0]?.id || '', quantity: 1, unitPrice: items[0]?.unitPrice || 0, notes: '' }]);
    setSelectedDocItemIndices([]);
    setModalError(null);
    setQuickScanInput('');
    setIsDocModalOpen(true);
  };

  const handleOpenEditInDoc = (doc: StockInDoc) => {
    setDocType('IN');
    setEditingInDoc(doc);
    setEditingOutDoc(null);
    setDocNumber(doc.docNumber);
    setDocDate(doc.date);
    setPartyName(doc.supplier);
    setMovementType(doc.entryType);
    setSelectedWarehouseId(doc.warehouseId);
    setDocStatus(doc.status === 'Draft' ? 'Draft' : 'Confirmed');
    setDocNotes(doc.notes || '');
    setDocItems(doc.items.map(it => ({ 
      itemId: it.itemId,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      notes: it.notes || ''
    })));
    setSelectedDocItemIndices([]);
    setModalError(null);
    setQuickScanInput('');
    setIsDocModalOpen(true);
  };

  const handleOpenEditOutDoc = (doc: StockOutDoc) => {
    setDocType('OUT');
    setEditingOutDoc(doc);
    setEditingInDoc(null);
    setDocNumber(doc.docNumber);
    setDocDate(doc.date);
    setPartyName(doc.recipient);
    setMovementType(doc.exitType);
    setSelectedWarehouseId(doc.warehouseId);
    setDocStatus(doc.status === 'Draft' ? 'Draft' : 'Confirmed');
    setDocNotes(doc.notes || '');
    setDocItems(doc.items.map(it => ({ 
      itemId: it.itemId,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      notes: it.notes || ''
    })));
    setSelectedDocItemIndices([]);
    setModalError(null);
    setQuickScanInput('');
    setIsDocModalOpen(true);
  };

  const handleDeleteInDoc = (doc: StockInDoc) => {
    setConfirmDeleteDoc({ type: 'IN', id: doc.id, docNumber: doc.docNumber });
  };

  const handleDeleteOutDoc = (doc: StockOutDoc) => {
    setConfirmDeleteDoc({ type: 'OUT', id: doc.id, docNumber: doc.docNumber });
  };

  const handleConfirmDelete = () => {
    if (!confirmDeleteDoc) return;
    if (confirmDeleteDoc.type === 'IN') {
      deleteStockInDoc(confirmDeleteDoc.id);
      showToast('info', `رسید ورود «${confirmDeleteDoc.docNumber}» حذف و موجودی انبار اصلاح شد.`);
    } else {
      deleteStockOutDoc(confirmDeleteDoc.id);
      showToast('info', `حواله خروج «${confirmDeleteDoc.docNumber}» حذف و موجودی انبار بازگردانده شد.`);
    }
    setConfirmDeleteDoc(null);
  };

  const handleConfirmDraftInDoc = (doc: StockInDoc) => {
    updateStockInDoc(doc.id, { status: 'Confirmed' });
    showToast('success', `رسید ورود «${doc.docNumber}» تایید نهایی شد و به موجودی اضافه گردید.`);
  };

  const handleConfirmDraftOutDoc = (doc: StockOutDoc) => {
    // Check stock availability before confirming a Draft Stock-Out
    for (const line of doc.items) {
      const avail = getItemQuantityInWarehouse(line.itemId, doc.warehouseId);
      if (avail < line.quantity) {
        const itm = items.find(i => i.id === line.itemId || i.code === line.itemId);
        showToast('error', `موجودی کالای «${itm?.name || line.itemId}» کافی نیست (موجود: ${avail} | درخواستی: ${line.quantity}).`);
        return;
      }
    }
    updateStockOutDoc(doc.id, { status: 'Confirmed' });
    showToast('success', `حواله خروج «${doc.docNumber}» تایید نهایی شد و از موجودی کسر گردید.`);
  };

  // Inline barcode/code quick-add inside New/Edit document modal (O(1) Map lookup)
  const handleQuickScanAddItem = () => {
    const raw = toEnglishDigits(quickScanInput).trim();
    if (!raw) return;
    const found = findItemFast(itemLookupIndexes, raw);
    if (!found) {
      setModalError(`کالایی با بارکد یا کد «${quickScanInput.trim()}» یافت نشد.`);
      return;
    }
    setModalError(null);
    setDocItems(prev => {
      const existingIdx = prev.findIndex(r => r.itemId === found.id);
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = { ...copy[existingIdx], quantity: (Number(copy[existingIdx].quantity) || 0) + 1 };
        return copy;
      }
      // Replace untouched single default row
      const isUntouchedSingle =
        prev.length === 1 && !prev[0].notes && prev[0].quantity === 1 && prev[0].itemId === (items[0]?.id || '');
      const newLine = { itemId: found.id, quantity: 1, unitPrice: found.unitPrice || found.price || 0, notes: '' };
      return isUntouchedSingle ? [newLine] : [...prev, newLine];
    });
    setQuickScanInput('');
    quickScanRef.current?.focus();
  };

  const handleAddItemLine = () => {
    setDocItems(prev => [
      ...prev, 
      { itemId: items[0]?.id || '', quantity: 1, unitPrice: items[0]?.unitPrice || 0, notes: '' }
    ]);
  };

  const handleRemoveItemLine = (idx: number) => {
    setDocItems(prev => prev.filter((_, i) => i !== idx));
    setSelectedDocItemIndices(prev => prev.filter(i => i !== idx).map(i => i > idx ? i - 1 : i));
  };

  // Doc items batch selection and delete handlers
  const handleToggleSelectDocItem = (idx: number) => {
    setSelectedDocItemIndices(prev => 
      prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx]
    );
  };

  const handleToggleSelectAllDocItems = () => {
    if (selectedDocItemIndices.length === docItems.length) {
      setSelectedDocItemIndices([]);
    } else {
      setSelectedDocItemIndices(docItems.map((_, idx) => idx));
    }
  };

  const handleBulkDeleteDocItems = () => {
    if (selectedDocItemIndices.length === 0) return;
    const selectedSet = new Set(selectedDocItemIndices);
    const remaining = docItems.filter((_, idx) => !selectedSet.has(idx));
    if (remaining.length === 0) {
      setDocItems([{ itemId: items[0]?.id || '', quantity: 1, unitPrice: items[0]?.unitPrice || 0, notes: '' }]);
    } else {
      setDocItems(remaining);
    }
    setSelectedDocItemIndices([]);
  };

  // Open Excel Import Modal
  const handleOpenExcelImport = (type: 'IN' | 'OUT', mode: 'apply_to_form' | 'create_new_doc') => {
    setExcelDocType(type);
    setExcelImportMode(mode);
    setIsExcelImportOpen(true);
  };

  // Apply parsed Excel items to the open document modal form
  const handleApplyExcelItemsToForm = (importedLines: { itemId: string; quantity: number; unitPrice: number; notes: string }[]) => {
    if (importedLines.length === 0) return;
    setDocItems(prev => {
      // Only replace if previous is a genuinely untouched single default row
      const isSingleDefaultRow =
        prev.length === 1 &&
        (!prev[0].notes || prev[0].notes === '') &&
        prev[0].quantity === 1 &&
        prev[0].itemId === (items[0]?.id || '');
      if (isSingleDefaultRow) {
        return importedLines;
      }
      return [...prev, ...importedLines];
    });
    showToast('success', `${importedLines.length} قلم کالا از اکسل با موفقیت به سند اضافه شد.`);
  };

  const handleSubmitDoc = (e: React.FormEvent, overrideStatus?: 'Confirmed' | 'Draft') => {
    e.preventDefault();
    setModalError(null);
    const trimmedDocNum = docNumber.trim();
    const targetStatus = overrideStatus || docStatus;

    if (!trimmedDocNum) {
      setModalError('شماره سند نمی‌تواند خالی باشد.');
      return;
    }
    if (!selectedWarehouseId) {
      setModalError('لطفاً انبار را انتخاب کنید.');
      return;
    }
    if (docItems.length === 0) {
      setModalError('حداقل یک قلم کالا باید در سند ثبت شود.');
      return;
    }

    // Duplicate doc number validation
    const dupExists =
      docType === 'IN'
        ? stockInDocs.some(d => d.docNumber.trim().toLowerCase() === trimmedDocNum.toLowerCase() && d.id !== editingInDoc?.id)
        : stockOutDocs.some(d => d.docNumber.trim().toLowerCase() === trimmedDocNum.toLowerCase() && d.id !== editingOutDoc?.id);
    if (dupExists) {
      setModalError(`شماره سند «${trimmedDocNum}» قبلاً ثبت شده است. لطفاً شماره دیگری وارد کنید.`);
      return;
    }

    // Row validation
    for (let i = 0; i < docItems.length; i++) {
      const row = docItems[i];
      if (!row.itemId) {
        setModalError(`در ردیف ${i + 1}، کالا انتخاب نشده است.`);
        return;
      }
      if (!Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0) {
        setModalError(`در ردیف ${i + 1}، تعداد باید عددی بزرگ‌تر از صفر باشد.`);
        return;
      }
    }

    const sanitizedItems = docItems.map(r => ({
      ...r,
      quantity: Number(r.quantity),
      unitPrice: Number(r.unitPrice) || 0,
    }));

    // Stock availability check for Confirmed Stock-Out documents
    if (docType === 'OUT' && targetStatus !== 'Draft') {
      const requiredByItem = new Map<string, number>();
      sanitizedItems.forEach(r => {
        requiredByItem.set(r.itemId, (requiredByItem.get(r.itemId) || 0) + r.quantity);
      });
      for (const [itemId, reqQty] of requiredByItem.entries()) {
        let available = getItemQuantityInWarehouse(itemId, selectedWarehouseId);
        // If editing a previously Confirmed doc in the same warehouse, add back its old quantity
        if (editingOutDoc && editingOutDoc.status !== 'Draft' && editingOutDoc.warehouseId === selectedWarehouseId) {
          const prevQty = editingOutDoc.items
            .filter(old => old.itemId === itemId)
            .reduce((s, o) => s + (Number(o.quantity) || 0), 0);
          available += prevQty;
        }
        if (available < reqQty) {
          const itm = items.find(i => i.id === itemId || i.code === itemId);
          setModalError(
            `موجودی کالای «${itm?.name || itemId}» در انبار انتخاب‌شده کافی نیست (موجودی قابل برداشت: ${available} | درخواستی: ${reqQty}).`
          );
          return;
        }
      }
    }

    if (docType === 'IN') {
      if (editingInDoc) {
        updateStockInDoc(editingInDoc.id, {
          docNumber: trimmedDocNum,
          date: docDate,
          supplier: partyName,
          warehouseId: selectedWarehouseId,
          entryType: movementType as StockInType,
          items: sanitizedItems,
          notes: docNotes,
          status: targetStatus,
        });
        showToast('success', `رسید ورود «${trimmedDocNum}» به‌روزرسانی و موجودی تطبیق داده شد.`);
      } else {
        createStockInDoc({
          docNumber: trimmedDocNum,
          date: docDate,
          supplier: partyName,
          registeredBy: currentUser.fullName,
          warehouseId: selectedWarehouseId,
          entryType: movementType as StockInType,
          items: sanitizedItems,
          notes: docNotes,
          status: targetStatus,
        });
        showToast(
          'success',
          targetStatus === 'Draft'
            ? `پیش‌نویس رسید ورود «${trimmedDocNum}» ثبت شد (تا زمان تایید نهایی روی موجودی اعمال نمی‌شود).`
            : `رسید ورود «${trimmedDocNum}» ثبت شد و موجودی انبار به‌روزرسانی گردید.`
        );
      }
    } else {
      if (editingOutDoc) {
        updateStockOutDoc(editingOutDoc.id, {
          docNumber: trimmedDocNum,
          date: docDate,
          recipient: partyName,
          warehouseId: selectedWarehouseId,
          exitType: movementType as StockOutType,
          items: sanitizedItems,
          notes: docNotes,
          status: targetStatus,
        });
        showToast('success', `حواله خروج «${trimmedDocNum}» به‌روزرسانی و موجودی تطبیق داده شد.`);
      } else {
        createStockOutDoc({
          docNumber: trimmedDocNum,
          date: docDate,
          recipient: partyName,
          registeredBy: currentUser.fullName,
          warehouseId: selectedWarehouseId,
          exitType: movementType as StockOutType,
          items: sanitizedItems,
          notes: docNotes,
          status: targetStatus,
        });
        showToast(
          'success',
          targetStatus === 'Draft'
            ? `پیش‌نویس حواله خروج «${trimmedDocNum}» ثبت شد (تا زمان تایید نهایی از موجودی کسر نمی‌شود).`
            : `حواله خروج «${trimmedDocNum}» ثبت شد و از موجودی انبار کسر گردید.`
        );
      }
    }

    setIsDocModalOpen(false);
  };

  return (
    <div className="space-y-5">
      {/* Non-blocking Toast Banner */}
      {toastMsg && (
        <div
          className={`fixed bottom-20 lg:bottom-6 left-4 right-4 sm:right-auto sm:left-6 sm:max-w-md z-[60] px-4 py-3 rounded-xl border shadow-lg flex items-center justify-between gap-3 text-xs font-semibold ${
            toastMsg.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
              : toastMsg.type === 'error'
              ? 'bg-rose-50 text-rose-900 border-rose-300'
              : 'bg-slate-900 text-white border-slate-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {toastMsg.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />}
            {toastMsg.type === 'error' && <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />}
            <span>{toastMsg.text}</span>
          </div>
          <button type="button" onClick={() => setToastMsg(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-xl border border-[#d5dbe3]">
        <div>
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <ArrowDownUp className="w-5 h-5 text-indigo-600" />
            مدیریت اسناد ورود و خروج کالا (رسید و حواله انبار)
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            ثبت اسناد رسمی خرید، مصرف پروژه، ضایعات، اصلاح موجودی و به‌روزرسانی خودکار کارتکس و بالانس انبارها
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Excel Import & Template buttons */}
          <button
            onClick={() => generateStockMovementItemsTemplate(activeSubTab, items, warehouses)}
            title="دانلود قالب استاندارد اکسل برای ورود/خروج اقلام"
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all cursor-pointer border border-slate-200"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            <span className="hidden sm:inline">دانلود فایل نمونه اکسل</span>
          </button>

          <button
            onClick={() => handleOpenExcelImport('IN', 'create_new_doc')}
            className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all cursor-pointer border border-emerald-300"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>ورود اکسل رسید ورود</span>
          </button>

          <button
            onClick={() => handleOpenExcelImport('OUT', 'create_new_doc')}
            className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-800 font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all cursor-pointer border border-rose-300"
          >
            <FileSpreadsheet className="w-4 h-4 text-rose-600" />
            <span>ورود اکسل حواله خروج</span>
          </button>

          <button
            onClick={() => handleOpenNewDoc('IN')}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all shadow-2xs active:scale-95 cursor-pointer"
          >
            <ArrowDownLeft className="w-4 h-4" />
            ثبت رسید جدید (ورود)
          </button>
          <button
            onClick={() => handleOpenNewDoc('OUT')}
            className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all shadow-2xs active:scale-95 cursor-pointer"
          >
            <ArrowUpRight className="w-4 h-4" />
            ثبت حواله جدید (خروج)
          </button>
        </div>
      </div>

      {/* Sub-Tab Toggle */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
        <button
          onClick={() => setActiveSubTab('IN')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-2 ${
            activeSubTab === 'IN'
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-2xs'
              : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <ArrowDownLeft className="w-4 h-4" />
          اسناد رسید ورود به انبار ({stockInDocs.length})
        </button>

        <button
          onClick={() => setActiveSubTab('OUT')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-2 ${
            activeSubTab === 'OUT'
              ? 'bg-rose-50 text-rose-700 border border-rose-200 shadow-2xs'
              : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <ArrowUpRight className="w-4 h-4" />
          اسناد حواله خروج از انبار ({stockOutDocs.length})
        </button>
      </div>

      {/* Advanced Full-Parameter Search Bar */}
      <div className="bg-white border border-slate-200 p-3.5 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-2xs">
        <div className="flex-1 min-w-[280px] relative">
          <Search className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            placeholder="جستجوی پیشرفته بر اساس هر پارامتر (شماره سند، نام یا کد کالا، بارکد، طرف حساب، انبار، ثبت‌کننده، توضیحات)..."
            className="w-full pr-10 pl-9 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:bg-white focus:border-indigo-500 transition-all shadow-2xs"
          />
          {searchFilter && (
            <button
              onClick={() => setSearchFilter('')}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 rounded-full"
              title="پاک کردن جستجو"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {searchFilter.trim() && (
          <div className="text-xs text-slate-500 font-medium flex items-center gap-1.5 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
            <span>نتیجه جستجو:</span>
            <span className="font-bold text-indigo-600 font-mono">
              {activeSubTab === 'IN' ? filteredStockInDocs.length : filteredStockOutDocs.length}
            </span>
            <span>مورد یافت شد</span>
            <button
              onClick={() => setSearchFilter('')}
              className="mr-1 text-xs text-rose-600 hover:underline font-bold"
            >
              نمایش همه
            </button>
          </div>
        )}
      </div>

      {/* Documents Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          {activeSubTab === 'IN' ? (
            <table className="w-full text-right text-xs text-slate-700">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="whitespace-nowrap p-3.5">شماره سند</th>
                  <th className="whitespace-nowrap p-3.5">تاریخ</th>
                  <th className="whitespace-nowrap p-3.5">نوع ورود</th>
                  <th className="whitespace-nowrap p-3.5">تامین‌کننده / مبدا</th>
                  <th className="whitespace-nowrap p-3.5">انبار مقصد</th>
                  <th className="whitespace-nowrap p-3.5 text-center">تعداد اقلام</th>
                  <th className="whitespace-nowrap p-3.5">کاربر ثبت‌کننده</th>
                  <th className="whitespace-nowrap p-3.5">وضعیت</th>
                  <th className="whitespace-nowrap p-3.5 text-center">مشاهده و چاپ رسمی</th>
                  <th className="whitespace-nowrap p-3.5 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredStockInDocs.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-8 text-center text-slate-400">
                      {searchFilter.trim()
                        ? `هیچ سند ورودی مطابق با عبارت «${searchFilter}» یافت نشد.`
                        : 'هیچ سند ورودی ثبت نشده است.'}
                    </td>
                  </tr>
                ) : (
                  stockInPagination.pageItems.map(doc => {
                    const wh = warehousesMap.get(doc.warehouseId);
                    return (
                      <tr 
                        key={doc.id} 
                        onClick={() => handleViewOfficialInDoc(doc)}
                        className="hover:bg-indigo-50/40 transition-colors cursor-pointer"
                      >
                        <td className="whitespace-nowrap p-3.5 font-mono font-bold text-emerald-600 flex items-center gap-1.5">
                          <Eye className="w-3.5 h-3.5 text-slate-400" />
                          {doc.docNumber}
                        </td>
                        <td className="whitespace-nowrap p-3.5 font-mono text-slate-500">{doc.date}</td>
                        <td className="whitespace-nowrap p-3.5">
                          <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                            {stockInTypeLabels[doc.entryType]}
                          </span>
                        </td>
                        <td className="whitespace-nowrap p-3.5 font-bold text-slate-800">{doc.supplier}</td>
                        <td className="whitespace-nowrap p-3.5 text-slate-600">{wh?.name}</td>
                        <td className="whitespace-nowrap p-3.5 font-mono font-bold text-center">{doc.items.length} قلم</td>
                        <td className="whitespace-nowrap p-3.5 text-slate-500">{doc.registeredBy}</td>
                        <td className="whitespace-nowrap p-3.5">
                          {doc.status === 'Draft' ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-50 text-amber-800 border border-amber-200 font-semibold flex items-center gap-1 w-fit">
                              <Clock className="w-3 h-3 text-amber-600" />
                              پیش‌نویس
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold flex items-center gap-1 w-fit">
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              تاییدشده
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => handleViewOfficialInDoc(doc)}
                            className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg border border-emerald-300 shadow-2xs text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                            title="مشاهده و چاپ رسید رسمی ورود انبار"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>چاپ سند</span>
                          </button>
                        </td>
                        <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-center gap-1">
                            {doc.status === 'Draft' && (
                              <button
                                type="button"
                                onClick={() => handleConfirmDraftInDoc(doc)}
                                className="px-2 py-1 text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                title="تایید نهایی و اعمال به موجودی"
                              >
                                <Check className="w-3 h-3" />
                                تایید
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleOpenEditInDoc(doc)}
                              className="p-1.5 text-slate-400 hover:text-[#1e3a5f] hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                              title="ویرایش رسید ورود"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteInDoc(doc)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                              title="حذف رسید ورود"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-right text-xs text-slate-700">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="whitespace-nowrap p-3.5">شماره سند</th>
                  <th className="whitespace-nowrap p-3.5">تاریخ</th>
                  <th className="whitespace-nowrap p-3.5">نوع خروج</th>
                  <th className="whitespace-nowrap p-3.5">تحویل‌گیرنده / پروژه</th>
                  <th className="whitespace-nowrap p-3.5">انبار مبدا</th>
                  <th className="whitespace-nowrap p-3.5 text-center">تعداد اقلام</th>
                  <th className="whitespace-nowrap p-3.5">کاربر ثبت‌کننده</th>
                  <th className="whitespace-nowrap p-3.5">وضعیت</th>
                  <th className="whitespace-nowrap p-3.5 text-center">مشاهده و چاپ رسمی</th>
                  <th className="whitespace-nowrap p-3.5 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredStockOutDocs.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-8 text-center text-slate-400">
                      {searchFilter.trim()
                        ? `هیچ سند خروجی مطابق با عبارت «${searchFilter}» یافت نشد.`
                        : 'هیچ سند خروجی ثبت نشده است.'}
                    </td>
                  </tr>
                ) : (
                  stockOutPagination.pageItems.map(doc => {
                    const wh = warehousesMap.get(doc.warehouseId);
                    return (
                      <tr 
                        key={doc.id} 
                        onClick={() => handleViewOfficialOutDoc(doc)}
                        className="hover:bg-rose-50/40 transition-colors cursor-pointer"
                      >
                        <td className="whitespace-nowrap p-3.5 font-mono font-bold text-rose-600 flex items-center gap-1.5">
                          <Eye className="w-3.5 h-3.5 text-slate-400" />
                          {doc.docNumber}
                        </td>
                        <td className="whitespace-nowrap p-3.5 font-mono text-slate-500">{doc.date}</td>
                        <td className="whitespace-nowrap p-3.5">
                          <span className="px-2 py-0.5 rounded text-[10px] bg-rose-50 text-rose-700 border border-rose-200 font-medium">
                            {stockOutTypeLabels[doc.exitType]}
                          </span>
                        </td>
                        <td className="whitespace-nowrap p-3.5 font-bold text-slate-800">{doc.recipient}</td>
                        <td className="whitespace-nowrap p-3.5 text-slate-600">{wh?.name}</td>
                        <td className="whitespace-nowrap p-3.5 font-mono font-bold text-center">{doc.items.length} قلم</td>
                        <td className="whitespace-nowrap p-3.5 text-slate-500">{doc.registeredBy}</td>
                        <td className="whitespace-nowrap p-3.5">
                          {doc.status === 'Draft' ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-50 text-amber-800 border border-amber-200 font-semibold flex items-center gap-1 w-fit">
                              <Clock className="w-3 h-3 text-amber-600" />
                              پیش‌نویس
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-50 text-rose-700 border border-rose-200 font-semibold flex items-center gap-1 w-fit">
                              <CheckCircle2 className="w-3 h-3 text-rose-600" />
                              تاییدشده
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => handleViewOfficialOutDoc(doc)}
                            className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg border border-rose-300 shadow-2xs text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                            title="مشاهده و چاپ حواله رسمی خروج انبار"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>چاپ سند</span>
                          </button>
                        </td>
                        <td className="whitespace-nowrap p-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-center gap-1">
                            {doc.status === 'Draft' && (
                              <button
                                type="button"
                                onClick={() => handleConfirmDraftOutDoc(doc)}
                                className="px-2 py-1 text-[10px] font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                title="تایید نهایی و کسر از موجودی"
                              >
                                <Check className="w-3 h-3" />
                                تایید
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleOpenEditOutDoc(doc)}
                              className="p-1.5 text-slate-400 hover:text-[#1e3a5f] hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                              title="ویرایش حواله خروج"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteOutDoc(doc)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                              title="حذف حواله خروج"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
        {activeSubTab === 'IN' ? (
          <PaginationBar
            currentPage={stockInPagination.currentPage}
            totalPages={stockInPagination.totalPages}
            totalItems={stockInPagination.totalItems}
            pageSize={stockInPagination.pageSize}
            startIndex={stockInPagination.startIndex}
            endIndex={stockInPagination.endIndex}
            onPageChange={stockInPagination.setPage}
            onPageSizeChange={stockInPagination.setPageSize}
          />
        ) : (
          <PaginationBar
            currentPage={stockOutPagination.currentPage}
            totalPages={stockOutPagination.totalPages}
            totalItems={stockOutPagination.totalItems}
            pageSize={stockOutPagination.pageSize}
            startIndex={stockOutPagination.startIndex}
            endIndex={stockOutPagination.endIndex}
            onPageChange={stockOutPagination.setPage}
            onPageSizeChange={stockOutPagination.setPageSize}
          />
        )}
      </div>

      {/* Modal Wizard for New / Edit Stock Document */}
      {isDocModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-3xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className={`font-bold text-sm flex items-center gap-2 ${docType === 'IN' ? 'text-emerald-600' : 'text-rose-600'}`}>
                {docType === 'IN' ? <ArrowDownLeft className="w-5 h-5" /> : <ArrowUpRight className="w-5 h-5" />}
                {editingInDoc 
                  ? `ویرایش رسید ورود (${editingInDoc.docNumber})`
                  : editingOutDoc
                  ? `ویرایش حواله خروج (${editingOutDoc.docNumber})`
                  : docType === 'IN' 
                  ? 'ثبت رسید ورودی جدید به انبار' 
                  : 'ثبت حواله خروجی جدید از انبار'}
              </h3>
              <button onClick={() => setIsDocModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(e) => handleSubmitDoc(e)} className="p-5 space-y-4 overflow-y-auto">
              {modalError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              {/* Quick Barcode / SKU Scanner Input */}
              <div className="flex items-center gap-2 bg-[#f4f6f9] p-2.5 rounded-lg border border-[#d5dbe3]">
                <QrCode className="w-4 h-4 text-[#1e3a5f] shrink-0" />
                <input
                  ref={quickScanRef}
                  type="text"
                  value={quickScanInput}
                  onChange={(e) => setQuickScanInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleQuickScanAddItem();
                    }
                  }}
                  placeholder="اسکن بارکد یا تایپ کد کالا + Enter برای افزودن سریع / افزایش تعداد..."
                  className="flex-1 bg-white px-2.5 py-1.5 border border-[#d5dbe3] rounded-md text-xs text-slate-800 font-mono focus:outline-none focus:border-[#1e3a5f]"
                />
                <button
                  type="button"
                  onClick={handleQuickScanAddItem}
                  className="px-3 py-1.5 bg-[#1e3a5f] hover:bg-[#162d4b] text-white rounded-md text-xs font-semibold cursor-pointer shrink-0"
                >
                  افزودن
                </button>
              </div>

              {/* Document Header Details */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">شماره سند*</label>
                  <input
                    type="text"
                    required
                    value={docNumber}
                    onChange={(e) => setDocNumber(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono text-slate-800 focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">تاریخ ثبت*</label>
                  <input
                    type="text"
                    required
                    value={docDate}
                    onChange={(e) => setDocDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {docType === 'IN' ? 'تامین‌کننده / فروشنده*' : 'تحویل‌گیرنده / پروژه*'}
                  </label>
                  <input
                    type="text"
                    required
                    value={partyName}
                    onChange={(e) => setPartyName(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {docType === 'IN' ? 'انبار مقصد*' : 'انبار مبدا*'}
                  </label>
                  <select
                    value={selectedWarehouseId}
                    onChange={(e) => setSelectedWarehouseId(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-indigo-500"
                  >
                    {warehouses.map(w => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">نوع عملیات*</label>
                  <select
                    value={movementType}
                    onChange={(e) => setMovementType(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-indigo-500"
                  >
                    {docType === 'IN' ? (
                      <>
                        <option value="Purchase">خرید جدید</option>
                        <option value="ProductionReturn">برگشت از تولید</option>
                        <option value="CustomerReturn">برگشت از مشتری</option>
                        <option value="TransferIn">انتقال ورودی</option>
                        <option value="StockAdjustment">اصلاح موجودی (افزایشی)</option>
                      </>
                    ) : (
                      <>
                        <option value="ProjectConsumption">مصرف در پروژه</option>
                        <option value="TransferOut">انتقال خروجی</option>
                        <option value="Sale">فروش محصول</option>
                        <option value="Scrap">ضایعات و سوخته</option>
                        <option value="StockAdjustment">اصلاح موجودی (کاهشی)</option>
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">کاربر ثبت‌کننده</label>
                  <input
                    type="text"
                    disabled
                    value={currentUser.fullName}
                    className="w-full px-2.5 py-1.5 bg-slate-100 border border-slate-200 rounded-lg text-xs text-slate-500 font-medium"
                  />
                </div>
              </div>

              {/* Items Table Lines */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100/70 p-2.5 rounded-xl border border-slate-200">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-800">اقلام و قطعات سند ({docItems.length}):</span>
                    {docItems.length > 1 && (
                      <button
                        type="button"
                        onClick={handleToggleSelectAllDocItems}
                        className="text-[11px] font-semibold text-slate-600 hover:text-indigo-600 flex items-center gap-1 cursor-pointer"
                      >
                        {selectedDocItemIndices.length === docItems.length ? (
                          <>
                            <CheckSquare className="w-3.5 h-3.5 text-indigo-600" />
                            <span>لغو انتخاب همه</span>
                          </>
                        ) : (
                          <>
                            <Square className="w-3.5 h-3.5" />
                            <span>انتخاب همه</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {selectedDocItemIndices.length > 0 && (
                      <button
                        type="button"
                        onClick={handleBulkDeleteDocItems}
                        className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-2xs transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف ردیف‌های انتخاب‌شده ({selectedDocItemIndices.length})</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleOpenExcelImport(docType, 'apply_to_form')}
                      className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-semibold flex items-center gap-1 shadow-2xs cursor-pointer transition-colors"
                      title="بارگذاری دسته‌جمعی اقلام این سند از فایل اکسل"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                      <span>بارگذاری اقلام از فایل اکسل</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleAddItemLine}
                      className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-semibold flex items-center gap-1 shadow-2xs cursor-pointer transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      افزودن دستی سطر
                    </button>
                  </div>
                </div>

                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {docItems.map((line, idx) => {
                    const itm = items.find(i => i.id === line.itemId || i.code === line.itemId);
                    const isSelected = selectedDocItemIndices.includes(idx);
                    return (
                      <div 
                        key={idx} 
                        className={`flex flex-col sm:grid sm:grid-cols-12 gap-2 p-2.5 rounded-xl border items-start sm:items-center transition-colors ${
                          isSelected ? 'bg-indigo-50/80 border-indigo-300' : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="w-full sm:col-span-5 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleSelectDocItem(idx)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer shrink-0 mt-3 sm:mt-0"
                          />
                          <div className="flex-1">
                            <label className="block text-[10px] text-slate-500 mb-0.5">انتخاب کالا / قطعه</label>
                            <select
                              value={line.itemId}
                              onChange={(e) => {
                                const selected = items.find(i => i.id === e.target.value);
                                const copy = [...docItems];
                                copy[idx].itemId = e.target.value;
                                if (selected) copy[idx].unitPrice = selected.unitPrice;
                                setDocItems(copy);
                              }}
                              className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs text-slate-800 font-semibold"
                            >
                              {items.map(i => (
                                <option key={i.id} value={i.id}>
                                  {i.name} — کد: {i.code} {i.barcode ? `| بارکد: ${i.barcode}` : ''} {i.group ? `(${i.group})` : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="w-full sm:col-span-2">
                          <label className="block text-[10px] text-slate-500 mb-0.5">تعداد ({itm?.unit || 'عدد'})</label>
                          <input
                            type="number"
                            min={1}
                            value={line.quantity}
                            onChange={(e) => {
                              const copy = [...docItems];
                              copy[idx].quantity = Number(e.target.value);
                              setDocItems(copy);
                            }}
                            className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs text-slate-800 font-mono text-center font-bold"
                          />
                        </div>

                        <div className="w-full sm:col-span-3">
                          <label className="block text-[10px] text-slate-500 mb-0.5">قیمت واحد (تومان)</label>
                          <input
                            type="number"
                            value={line.unitPrice}
                            onChange={(e) => {
                              const copy = [...docItems];
                              copy[idx].unitPrice = Number(e.target.value);
                              setDocItems(copy);
                            }}
                            className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs text-slate-800 font-mono"
                          />
                        </div>

                        <div className="w-full sm:col-span-2 text-center pt-2 sm:pt-3">
                          {docItems.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveItemLine(idx)}
                              className="text-rose-600 hover:text-rose-700 p-1 flex items-center justify-center gap-1 w-full sm:w-auto cursor-pointer"
                              title="حذف این ردیف"
                            >
                              <Trash2 className="w-4 h-4 mx-auto" />
                              <span className="inline sm:hidden text-[10px] font-bold">حذف این ردیف</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">توضیحات و یادداشت سند</label>
                <textarea
                  rows={2}
                  value={docNotes}
                  onChange={(e) => setDocNotes(e.target.value)}
                  placeholder="توضیحات اضافی مانند شماره بارنامه، ردیف فاکتور خرید یا نام تحویل گیرنده"
                  className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:bg-white focus:border-indigo-500"
                ></textarea>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIsDocModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 text-slate-700 rounded-lg text-xs hover:bg-slate-200 font-medium cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="button"
                  onClick={(e) => handleSubmitDoc(e as any, 'Draft')}
                  className="px-4 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  ذخیره به عنوان پیش‌نویس
                </button>
                <button
                  type="submit"
                  className={`px-5 py-2 font-semibold text-white rounded-lg text-xs cursor-pointer ${
                    docType === 'IN' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {editingInDoc || editingOutDoc ? 'تایید و ذخیره تغییرات' : 'تایید و ثبت نهایی سند'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Non-blocking Delete Confirmation Modal */}
      {confirmDeleteDoc && (
        <div className="fixed inset-0 z-[70] bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#d5dbe3] rounded-xl w-full max-w-sm p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-bold text-sm text-slate-900">تایید حذف سند انبار</h4>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  آیا از حذف {confirmDeleteDoc.type === 'IN' ? 'رسید ورود' : 'حواله خروج'} شماره{' '}
                  <strong className="font-mono text-slate-900">{confirmDeleteDoc.docNumber}</strong> اطمینان دارید؟
                  موجودی انبار به صورت خودکار اصلاح خواهد شد.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmDeleteDoc(null)}
                className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-medium cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                حذف و اصلاح موجودی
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

      {/* Excel Bulk Stock Movement Import Modal */}
      {isExcelImportOpen && (
        <StockMovementExcelImportModal
          isOpen={isExcelImportOpen}
          initialDocType={excelDocType}
          mode={excelImportMode}
          onClose={() => setIsExcelImportOpen(false)}
          onApplyItems={handleApplyExcelItemsToForm}
        />
      )}
    </div>
  );
};

