import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { translations, Language } from '../utils/translations';
import { 
  Item, ItemGroup, Warehouse, InventoryBalance, BOM, Project, ProjectStep, Operator, User, UserRole,
  StockInDoc, StockOutDoc, WarehouseTransfer, PurchaseRequest, ProductionLog, MaterialHandover,
  TraceabilityEvent, SystemNotification, NotificationType, AuditLog, Contractor, StockCountingSession, StockCountingItem,
  ChatMessage, ChatChannel, ChatAttachment, ContractorWageContract, ContractorFinancialTransaction,
  MessengerBackupConfig, IncomingChatAlertData, FiscalYear
} from '../types';
import { InitialStockParsedRow } from '../utils/excelUtils';
import {
  resolveBackendApiUrl,
  verifyServerActivationCode,
  formatHardwareCodeFromRaw,
  getFallbackClientHardwareCode,
  isTauriRuntime
} from '../utils/hardwareLicense';
import { calculateAllProjectStageTargets, applySmartTargetsToProjectSteps } from '../utils/smartBOMCalculator';
import { normalizeUsername } from '../utils/security';
import {
  authFetch,
  clearAuthToken,
  downloadWithAuth,
  getAuthToken,
  onUnauthorized,
  setAuthToken,
} from '../utils/authToken';
import { 
  soundEngine, requestBrowserNotificationPermission, sendNativeBrowserNotification, 
  getBrowserNotificationPermission, registerNotificationNavigationHandler, flashDocumentTitle
} from '../utils/browserNotifications';
import { 
  INITIAL_ITEMS, INITIAL_ITEM_GROUPS, INITIAL_WAREHOUSES, INITIAL_CONTRACTORS, INITIAL_INVENTORY, INITIAL_BOMS, 
  INITIAL_PROJECTS, INITIAL_OPERATORS, INITIAL_USERS, INITIAL_STOCK_COUNTINGS, INITIAL_STOCK_IN_DOCS, 
  INITIAL_STOCK_OUT_DOCS, INITIAL_TRANSFERS, INITIAL_PURCHASE_REQUESTS, 
  INITIAL_PRODUCTION_LOGS, INITIAL_MATERIAL_HANDOVERS, INITIAL_NOTIFICATIONS, INITIAL_TRACEABILITY, INITIAL_AUDIT_LOGS,
  INITIAL_CHANNELS, INITIAL_MESSAGES, INITIAL_CONTRACTOR_CONTRACTS, INITIAL_CONTRACTOR_TRANSACTIONS, INITIAL_FISCAL_YEARS
} from '../data/mockData';

interface AppContextType {
  // Active User & Permissions
  currentUser: User;
  setCurrentUser: (user: User) => void;
  users: User[];
  isAuthenticated: boolean;
  login: (username: string, pass: string) => Promise<{ success: boolean; message: string }>;
  logout: () => void;
  addUser: (user: Omit<User, 'id'>) => void;
  updateUser: (id: string, updated: Partial<User>) => void;
  deleteUser: (id: string) => void;
  changePassword: (userId: string, oldPass: string, newPass: string) => Promise<{ success: boolean; message: string }>;
  adminResetPassword: (userId: string, newPass: string) => Promise<{ success: boolean; message: string }>;
  hasTabPermission: (tabId: string) => boolean;
  hasActionPermission: (action: 'add' | 'edit' | 'delete' | 'export') => boolean;
  
  // Tab Navigation
  activeTab: string;
  setActiveTab: (tab: string) => void;
  
  // Data Collections
  items: Item[];
  itemGroups: ItemGroup[];
  warehouses: Warehouse[];
  contractors: Contractor[];
  contractorContracts: ContractorWageContract[];
  contractorTransactions: ContractorFinancialTransaction[];
  inventory: InventoryBalance[];
  boms: BOM[];
  projects: Project[];
  operators: Operator[];
  stockCountings: StockCountingSession[];
  stockInDocs: StockInDoc[];
  stockOutDocs: StockOutDoc[];
  transfers: WarehouseTransfer[];
  purchaseRequests: PurchaseRequest[];
  productionLogs: ProductionLog[];
  materialHandovers: MaterialHandover[];
  notifications: SystemNotification[];
  messages: ChatMessage[];
  channels: ChatChannel[];
  traceabilityEvents: TraceabilityEvent[];
  auditLogs: AuditLog[];
  fiscalYears: FiscalYear[];
  
  // Instant Messaging & Chat
  sendChatMessage: (data: { message: string; channelId?: string; recipientId?: string; attachments?: ChatAttachment[]; replyToId?: string }) => Promise<boolean>;
  deleteChatMessage: (id: string) => Promise<boolean>;
  toggleMessageReaction: (messageId: string, emoji: string) => Promise<boolean>;
  markChatAsRead: (options?: { channelId?: string; senderId?: string; messageIds?: string[] }) => Promise<void>;
  unreadMessagesCount: number;

  // Browser & Sound Notifications & Strong Chat Alerts
  sendSystemNotification: (notif: { 
    type: NotificationType; 
    title: string; 
    message: string; 
    linkTab?: string; 
    targetUserId?: string; 
    targetRole?: UserRole | 'All'; 
    priority?: 'normal' | 'urgent' | 'high'; 
    senderName?: string; 
    senderId?: string;
    metadata?: Record<string, any>;
  }) => void;
  browserNotificationPermission: NotificationPermission | 'unsupported';
  requestNotificationPermission: () => Promise<NotificationPermission | 'unsupported'>;
  soundEnabled: boolean;
  setSoundEnabled: (enabled: boolean) => void;
  testBrowserNotification: () => void;
  testIncomingMessageAlert: () => void;
  unreadCount: number;
  incomingChatAlert: IncomingChatAlertData | null;
  dismissIncomingChatAlert: () => void;
  openChatWithUser: (userId: string) => void;
  activeChatRecipientId: string | null;
  setActiveChatRecipientId: (id: string | null) => void;

  
  // Actions
  addMaterialHandover: (handover: Omit<MaterialHandover, 'id' | 'createdAt'>) => void;
  addItem: (
    item: Omit<Item, 'id' | 'createdAt'>, 
    initialStock?: { quantity: number; warehouseId: string; notes?: string }
  ) => void;
  updateItem: (id: string, updated: Partial<Item>) => void;
  deleteItem: (id: string) => void;
  deleteItemsBatch: (ids: string[]) => void;
  
  addItemGroup: (group: Omit<ItemGroup, 'id'>) => void;
  updateItemGroup: (id: string, updated: Partial<ItemGroup>) => void;
  deleteItemGroup: (id: string) => void;
  restoreDefaultItemGroups: () => { addedCount: number; message: string };
  
  addWarehouse: (wh: Omit<Warehouse, 'id'>) => void;
  updateWarehouse: (id: string, updated: Partial<Warehouse>) => void;
  deleteWarehouse: (id: string) => void;

  addContractor: (cont: Omit<Contractor, 'id'>) => void;
  updateContractor: (id: string, updated: Partial<Contractor>) => void;
  deleteContractor: (id: string) => void;
  
  // Contractor Financial & Wage System (قراردادهای کارمزد و اسناد حسابداری دوبل)
  addContractorContract: (contract: Omit<ContractorWageContract, 'id'>) => void;
  updateContractorContract: (id: string, updated: Partial<ContractorWageContract>) => void;
  deleteContractorContract: (id: string) => void;
  
  addContractorTransaction: (tx: Omit<ContractorFinancialTransaction, 'id' | 'createdAt'>) => void;
  updateContractorTransaction: (id: string, updated: Partial<ContractorFinancialTransaction>) => void;
  deleteContractorTransaction: (id: string) => void;
  
  getContractorFinancialSummary: (contractorId: string) => {
    totalDebit: number;    // کل بدهکار (پرداخت‌ها و کسورات)
    totalCredit: number;   // کل بستانکار (کارمزد استحقاقی تولید)
    balance: number;       // مانده (بستانکاری یا بدهکاری)
    status: 'Creditor' | 'Debtor' | 'Settled'; // وضعیت (بستانکار / بدهکار / تسویه)
    totalProducedQuantity: number; // کل تیراژ تولید شده توسط پیمانکار
    activeContractsCount: number;
    transactionsCount: number;
  };
  
  addBOM: (bom: Omit<BOM, 'id' | 'createdAt'>) => void;
  updateBOM: (id: string, updated: Partial<BOM>) => void;
  deleteBOM: (id: string) => void;
  deleteBOMComponentItem: (bomId: string, itemIndex: number) => void;
  addBOMComponentItem: (bomId: string, item: { itemId: string; quantityNeeded: number; unit?: string; scrapAllowancePercent?: number; notes?: string }) => void;
  updateBOMComponentItem: (bomId: string, itemIndex: number, updated: { quantityNeeded?: number; scrapAllowancePercent?: number; unit?: string; notes?: string }) => void;
  
  // Excel Batch Import Actions
  importItemsBatch: (newItems: Omit<Item, 'id' | 'createdAt'>[], groupsToCreate?: { name: string; subGroup: string }[]) => { count: number; updatedCount: number };
  importInitialStockBatch: (rows: InitialStockParsedRow[]) => { count: number; docNumber: string };
  importBOMsBatch: (newBoms: Omit<BOM, 'id' | 'createdAt'>[]) => { count: number };
  
  // Multi-Level Project Stage Auto-Calculation & Automated Progress Engine
  deleteMaterialHandover: (id: string) => void;
  applySmartStageTargetsToProject: (projectId: string, customOverrides?: { projectScrap?: number; stepScraps?: Record<string, number> }) => { success: boolean; message: string; count: number };
  handoverStepMaterials: (data: {
    projectId: string;
    stepId: string;
    operatorId: string;
    operatorName: string;
    supervisorName?: string;
    sourceWarehouseId: string;
    items: { itemId: string; quantity: number; notes?: string }[];
    salonName?: string;
    machineCode?: string;
    notes?: string;
  }) => { success: boolean; message: string; docNumber: string };
  recordStepOutputReceipt: (data: {
    projectId: string;
    stepId: string;
    quantityProduced: number;
    quantityScrapped?: number;
    operatorId: string;
    operatorName: string;
    shift?: 'Morning' | 'Evening' | 'Night';
    targetWarehouseId: string;
    sourceWarehouseId?: string;
    machineCode?: string;
    notes?: string;
  }) => { success: boolean; message: string; newStepProgress: number; newProjectProgress: number; isCompleted: boolean };
  calculateProjectProgressSummary: (project: Project) => {
    totalSteps: number;
    completedSteps: number;
    inProgressSteps: number;
    pendingSteps: number;
    averageProgressPercent: number;
    stepsSummary: {
      stepId: string;
      stepName: string;
      targetQuantity: number;
      completedQuantity: number;
      scrapQuantity: number;
      progressPercent: number;
      status: 'Pending' | 'InProgress' | 'Completed';
    }[];
  };
  
  addProject: (proj: Omit<Project, 'id'>) => void;
  updateProject: (id: string, updated: Partial<Project>) => void;
  deleteProject: (id: string) => void;
  duplicateProject: (projectId: string, customOptions?: { name?: string; code?: string; client?: string; targetQuantity?: number; copySteps?: boolean }) => Project;
  updateProjectStep: (projectId: string, stepId: string, status: 'Pending' | 'InProgress' | 'Completed') => void;
  updateProjectStepDetails: (projectId: string, stepId: string, updated: Partial<ProjectStep>) => void;
  addProjectSubStep: (projectId: string, parentStepId: string, step: Omit<ProjectStep, 'id'>) => void;
  deleteProjectStep: (projectId: string, stepId: string) => void;

  // Stock Counting / Inventory Audit
  createStockCountingSession: (session: Omit<StockCountingSession, 'id' | 'createdAt'>) => void;
  updateStockCountItem: (
    sessionId: string, 
    itemId: string, 
    physicalQty: number, 
    notes?: string, 
    firstCount?: number, 
    secondCount?: number, 
    finalCount?: number,
    thirdCount?: number,
    tagNumber?: string
  ) => void;
  updateStockCountingSession: (sessionId: string, updated: Partial<StockCountingSession>) => void;
  deleteStockCountingSession: (sessionId: string) => void;
  applyStockCountingAdjustments: (sessionId: string) => void;

  // Fiscal Year & Year-End Closing / Opening Vouchers
  createFiscalYear: (fy: Omit<FiscalYear, 'id' | 'createdAt'>) => void;
  closeFiscalYearAndRollover: (data: {
    closingYearId: string;
    nextYearCode: string;
    nextYearTitle: string;
    nextYearStartDate: string;
    nextYearEndDate: string;
    notes?: string;
  }) => {
    success: boolean;
    message: string;
    closingDocsCount: number;
    openingDocsCount: number;
    totalValuation: number;
  };
  
  // Core Inventory & Production Operations
  createStockInDoc: (doc: Omit<StockInDoc, 'id' | 'createdAt'>) => void;
  updateStockInDoc: (id: string, updated: Partial<StockInDoc>) => void;
  deleteStockInDoc: (id: string) => void;

  createStockOutDoc: (doc: Omit<StockOutDoc, 'id' | 'createdAt'>) => void;
  updateStockOutDoc: (id: string, updated: Partial<StockOutDoc>) => void;
  deleteStockOutDoc: (id: string) => void;

  createTransfer: (transfer: Omit<WarehouseTransfer, 'id' | 'createdAt'>) => void;
  updateTransfer: (id: string, updated: Partial<WarehouseTransfer>) => void;
  updateTransferStatus: (id: string, status: 'Pending' | 'InTransit' | 'Completed' | 'Rejected') => void;
  dispatchTransfer: (id: string, details: { dispatchedBy: string; handlerName: string; driverPhone?: string; vehicleNumber?: string; notes?: string }) => void;
  receiveTransfer: (id: string, details: { receivedBy: string; notes?: string }) => void;
  rejectTransfer: (id: string, reason: string) => void;
  deleteTransfer: (id: string) => void;

  createPurchaseRequest: (req: Omit<PurchaseRequest, 'id' | 'createdAt'>) => void;
  updatePurchaseRequest: (id: string, updated: Partial<PurchaseRequest>) => void;
  updatePurchaseRequestStatus: (id: string, status: PurchaseRequest['status']) => void;
  deletePurchaseRequest: (id: string) => void;

  // Production Logs & Operators
  updateProductionLog: (id: string, updated: Partial<ProductionLog>) => void;
  deleteProductionLog: (id: string) => void;
  addOperator: (op: Omit<Operator, 'id'>) => void;
  updateOperator: (id: string, updated: Partial<Operator>) => void;
  deleteOperator: (id: string) => void;
  
  // Core Auto-BOM Production Engine
  registerProduction: (data: {
    operatorId: string;
    operatorName: string;
    shift: 'Morning' | 'Evening' | 'Night';
    projectId: string;
    stepId: string;
    finishedItemId: string;
    quantityProduced: number;
    quantityScrapped: number;
    date: string;
    time: string;
    machineCode: string;
    sourceWarehouseId: string;
    targetWarehouseId: string;
    notes?: string;
  }) => { success: boolean; message: string; shortages?: { itemName: string; required: number; available: number }[] };

  // Utilities
  getItemQuantityInWarehouse: (itemId: string, warehouseId: string) => number;
  getTotalItemQuantity: (itemId: string) => number;
  markNotificationAsRead: (id: string) => void;
  markAllNotificationsAsRead: () => void;
  clearNotification: (id: string) => void;
  clearAllUserNotifications: () => void;
  resetToInitialData: () => void;
  exportDatabaseSQL: (type?: 'Manual' | 'Auto', options?: { includeChats?: boolean; includeAttachments?: boolean; dialect?: 'postgresql' | 'sqlite' }) => Promise<{ success: boolean; fileName?: string; sizeKb?: number; error?: string }>;
  restoreDatabaseFromSqlFile: (file: File) => Promise<{ success: boolean; message: string }>;
  exportDatabaseJSON: (type?: 'Manual' | 'Auto', options?: { includeChats?: boolean; includeAttachments?: boolean }) => void;
  importDatabaseJSON: (jsonStr: string) => boolean;
  
  // Language & i18n
  language: 'fa' | 'en';
  setLanguage: (lang: 'fa' | 'en') => void;
  t: (key: string, fallback?: string) => string;

  // Backup Schedule Settings
  autoBackupIntervalHours: number;
  setAutoBackupIntervalHours: (hours: number) => void;
  lastBackupTimestamp: string;
  backupHistory: Array<{ id: string; timestamp: string; fileName: string; sizeKb: number; type: 'Manual' | 'Auto' }>;

  // QR & Search Modal triggers
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  isScannerOpen: boolean;
  setIsScannerOpen: (open: boolean) => void;
  isMobileMenuOpen: boolean;
  setIsMobileMenuOpen: (open: boolean) => void;

  // Installation Setup Wizard & Hardware License Authorization state
  isInstalled: boolean;
  setIsInstalled: (installed: boolean) => void;
  isNodeAuthorized: boolean;
  isCheckingLicense: boolean;
  refreshLicenseAuthorization: () => Promise<boolean>;
  companyName: string;
  setCompanyName: (name: string) => void;
  completeInstallation: (companyName: string, adminUser: string, adminPass: string, adminFullName?: string) => Promise<{ success: boolean; message?: string }>;

  // Centralized Linux Server Real-Time Sync & Status
  serverSyncStatus: 'connected' | 'syncing' | 'offline' | 'error';
  isRealtimeLive: boolean;
  lastSyncTime: string | null;
  serverVersion: number;
  serverInfo: any;
  serverUrl: string;
  setServerUrl: (url: string) => void;
  getApiUrl: (path: string) => string;
  testServerConnection: (testUrl?: string) => Promise<{ success: boolean; latencyMs?: number; message?: string; serverInfo?: any }>;
  forceSyncWithServer: (customUrl?: string) => Promise<boolean>;
  resetServerDatabase: () => Promise<boolean>;
  resetToEmptyDatabase: () => Promise<boolean>;
  loadDemoData: () => Promise<boolean>;
  resetToSetupWizard: () => Promise<boolean>;

  // Messenger Bots (Telegram & Bale) Auto Backup & Alerts
  messengerConfig: MessengerBackupConfig;
  updateMessengerConfig: (config: Partial<MessengerBackupConfig>) => Promise<boolean>;
  sendBackupToMessengers: (target?: 'all' | 'telegram' | 'bale') => Promise<{ success: boolean; results?: any; error?: string }>;
  testMessengerBot: (
    platform: 'telegram' | 'bale', 
    botToken?: string, 
    chatId?: string,
    options?: { proxyUrl?: string; apiBaseUrl?: string }
  ) => Promise<{ success: boolean; message: string }>;
  isSendingMessengerBackup: boolean;

  // Lite Mode / Performance Toggle for Low-End Devices
  liteMode: boolean;
  setLiteMode: (lite: boolean) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const STORAGE_KEY = 'electro_stock_db_v1';

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    try {
      if (localStorage.getItem(`${STORAGE_KEY}_is_installed`) === 'true') return true;
      if (localStorage.getItem(`${STORAGE_KEY}_node_mode`) === 'client') return true;
      if (typeof window !== 'undefined' && !isTauriRuntime()) {
        const host = window.location.hostname;
        if (host && host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.localhost')) {
          localStorage.setItem(`${STORAGE_KEY}_is_installed`, 'true');
          localStorage.setItem(`${STORAGE_KEY}_node_mode`, 'client');
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  });

  const [isNodeAuthorized, setIsNodeAuthorized] = useState<boolean>(false);
  const [isCheckingLicense, setIsCheckingLicense] = useState<boolean>(true);

  const [companyName, setCompanyNameState] = useState<string>(() => {
    try {
      return localStorage.getItem(`${STORAGE_KEY}_company_name`) || '';
    } catch {
      return '';
    }
  });

  const setCompanyName = (name: string) => {
    setCompanyNameState(name);
    localStorage.setItem(`${STORAGE_KEY}_company_name`, name);
  };

  const GUEST_USER: User = {
    id: 'usr-guest',
    username: 'guest',
    fullName: 'کاربر مهمان',
    role: 'Operator',
    department: 'تولید',
    email: '',
    allowedTabs: []
  };

  const [users, setUsers] = useState<User[]>(() => {
    const raw = loadStorage<User[]>('users', []);
    if (!Array.isArray(raw)) return [];
    return raw.map(({ password: _strippedPassword, ...rest }) => rest);
  });

  // Security: always require server-verified login token per runtime session (never bypass via localStorage flag)
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<User>(GUEST_USER);

  const [activeTab, setActiveTab] = useState<string>('dashboard');
  
  const [items, setItems] = useState<Item[]>(() => loadStorage('items', []));
  const [itemGroups, setItemGroups] = useState<ItemGroup[]>(() => loadStorage('itemGroups', []));
  const [warehouses, setWarehouses] = useState<Warehouse[]>(() => loadStorage('warehouses', []));
  const [contractors, setContractors] = useState<Contractor[]>(() => loadStorage('contractors', []));
  const [contractorContracts, setContractorContracts] = useState<ContractorWageContract[]>(() => loadStorage('contractorContracts', []));
  const [contractorTransactions, setContractorTransactions] = useState<ContractorFinancialTransaction[]>(() => loadStorage('contractorTransactions', []));
  const [inventory, setInventory] = useState<InventoryBalance[]>(() => loadStorage('inventory', []));
  const [boms, setBoms] = useState<BOM[]>(() => loadStorage('boms', []));
  const [projects, setProjects] = useState<Project[]>(() => loadStorage('projects', []));
  const [operators, setOperators] = useState<Operator[]>(() => loadStorage('operators', []));
  const [stockCountings, setStockCountings] = useState<StockCountingSession[]>(() => loadStorage('stockCountings', []));
  const [stockInDocs, setStockInDocs] = useState<StockInDoc[]>(() => loadStorage('stockInDocs', []));
  const [stockOutDocs, setStockOutDocs] = useState<StockOutDoc[]>(() => loadStorage('stockOutDocs', []));
  const [transfers, setTransfers] = useState<WarehouseTransfer[]>(() => loadStorage('transfers', []));
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequest[]>(() => loadStorage('purchaseRequests', []));
  const [productionLogs, setProductionLogs] = useState<ProductionLog[]>(() => loadStorage('productionLogs', []));
  const [materialHandovers, setMaterialHandovers] = useState<MaterialHandover[]>(() => loadStorage('materialHandovers', []));
  const [notifications, setNotifications] = useState<SystemNotification[]>(() => loadStorage('notifications', []));
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadStorage('messages', []));
  const [channels, setChannels] = useState<ChatChannel[]>(() => {
    const loaded = loadStorage('channels', INITIAL_CHANNELS);
    if (!loaded || loaded.length === 0) return INITIAL_CHANNELS;
    if (!loaded.some((c: any) => c.id === 'staff-coordination')) {
      const staffChannel = INITIAL_CHANNELS.find(c => c.id === 'staff-coordination') || {
        id: 'staff-coordination',
        name: 'هماهنگی پرسنل و تردد شیفت',
        description: 'کانال اختصاصی ثبت ورود و خروج شیفت، اعلام حضور و هماهنگی تردد پرسنل کارخانه و انبار',
        icon: 'Users'
      };
      return [loaded[0], staffChannel, ...loaded.slice(1)];
    }
    return loaded;
  });
  const [browserNotificationPermission, setBrowserNotificationPermission] = useState<NotificationPermission | 'unsupported'>(getBrowserNotificationPermission());
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(soundEngine.isSoundEnabled());
  const [traceabilityEvents, setTraceabilityEvents] = useState<TraceabilityEvent[]>(() => loadStorage('traceabilityEvents', []));
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>(() => loadStorage('auditLogs', []));
  const [fiscalYears, setFiscalYears] = useState<FiscalYear[]>(() => {
    const loaded = loadStorage('fiscalYears', INITIAL_FISCAL_YEARS);
    return Array.isArray(loaded) && loaded.length > 0 ? loaded : INITIAL_FISCAL_YEARS;
  });
  const [incomingChatAlert, setIncomingChatAlert] = useState<IncomingChatAlertData | null>(null);
  const [activeChatRecipientId, setActiveChatRecipientId] = useState<string | null>(null);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const isMessageTrackingInitializedRef = useRef<boolean>(false);

  const dismissIncomingChatAlert = useCallback(() => {
    setIncomingChatAlert(null);
  }, []);

  const openChatWithUser = useCallback((userId: string) => {
    setActiveChatRecipientId(userId);
    setActiveTab('chat');
  }, []);

  const checkForNewIncomingMessages = useCallback((incomingMessages: ChatMessage[]) => {
    if (!incomingMessages || !Array.isArray(incomingMessages)) return;

    if (!isMessageTrackingInitializedRef.current) {
      incomingMessages.forEach(m => seenMessageIdsRef.current.add(m.id));
      isMessageTrackingInitializedRef.current = true;
      return;
    }

    const newIncoming = incomingMessages.filter(m => 
      !seenMessageIdsRef.current.has(m.id) &&
      m.senderId !== currentUser.id &&
      m.senderName !== currentUser.fullName &&
      (m.recipientId === currentUser.id || (!m.recipientId && m.channelId))
    );

    incomingMessages.forEach(m => seenMessageIdsRef.current.add(m.id));

    if (newIncoming.length > 0) {
      const latestMsg = newIncoming[newIncoming.length - 1];

      soundEngine.play('urgent_message');

      setIncomingChatAlert({
        id: latestMsg.id,
        senderId: latestMsg.senderId,
        senderName: latestMsg.senderName,
        senderRole: latestMsg.senderRole,
        message: latestMsg.message,
        timestamp: latestMsg.timestamp,
        channelId: latestMsg.channelId,
        unreadCount: newIncoming.length
      });

      sendNativeBrowserNotification(`💬 پیام جدید از ${latestMsg.senderName}`, {
        body: latestMsg.message.length > 80 ? `${latestMsg.message.substring(0, 80)}...` : latestMsg.message,
        linkTab: 'chat',
        soundType: 'urgent_message',
        tag: `chat-sender-${latestMsg.senderId}`,
        metadata: { senderId: latestMsg.senderId, channelId: latestMsg.channelId },
        vibrate: [200, 100, 200, 100, 200],
        requireInteraction: true
      });

      flashDocumentTitle(`پیام جدید از ${latestMsg.senderName}`);
    }
  }, [currentUser]);

  const setSoundEnabled = (enabled: boolean) => {
    soundEngine.setSoundEnabled(enabled);
    setSoundEnabledState(enabled);
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Optimized Lite Mode State (Default ON across all platforms to prevent UI lag/freeze; user can opt into Glass mode)
  const [liteMode, setLiteModeState] = useState<boolean>(() => {
    let initialLite = true;
    try {
      const saved = localStorage.getItem(`${STORAGE_KEY}_lite_mode`);
      if (saved === 'false') {
        initialLite = false;
      }
    } catch {
      initialLite = true;
    }
    try {
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('lite-mode-active', initialLite);
      }
    } catch {}
    return initialLite;
  });

  const setLiteMode = (lite: boolean) => {
    setLiteModeState(lite);
    try {
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('lite-mode-active', lite);
      }
      localStorage.setItem(`${STORAGE_KEY}_lite_mode`, String(lite));
    } catch {}
  };

  // Language State
  const [language, setLanguageState] = useState<Language>(() => {
    try {
      const stored = localStorage.getItem(`${STORAGE_KEY}_language`);
      return (stored === 'en' || stored === 'fa') ? stored : 'fa';
    } catch {
      return 'fa';
    }
  });

  const setLanguage = (lang: Language) => {
    setLanguageState(lang);
    localStorage.setItem(`${STORAGE_KEY}_language`, lang);
  };

  // Central Server Connection Endpoint (Custom IP / LAN hostname for Tauri & Web Clients)
  const [serverUrl, setServerUrlState] = useState<string>(() => {
    try {
      const explicit = localStorage.getItem(`${STORAGE_KEY}_serverUrl`);
      if (explicit) return explicit;
      // Auto-detect if browser was served from Central Server LAN IP (e.g. http://192.168.41.43:2525)
      if (typeof window !== 'undefined' && !isTauriRuntime()) {
        const host = window.location.hostname;
        if (host && host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.localhost')) {
          return window.location.origin;
        }
      }
      return '';
    } catch {
      return '';
    }
  });

  const setServerUrl = (url: string) => {
    const cleanUrl = url.trim().replace(/\/+$/, '');
    setServerUrlState(cleanUrl);
    try {
      localStorage.setItem(`${STORAGE_KEY}_serverUrl`, cleanUrl);
    } catch {}
  };

  const getApiUrl = (path: string): string => {
    return resolveBackendApiUrl(path, serverUrl);
  };

  const testServerConnection = async (targetUrl?: string): Promise<{ success: boolean; latencyMs?: number; message?: string; serverInfo?: any }> => {
    const urlToTest = targetUrl !== undefined ? targetUrl.trim().replace(/\/+$/, '') : serverUrl;
    const endpoint = resolveBackendApiUrl('/api/health', urlToTest);
    const start = performance.now();
    try {
      const res = await fetch(endpoint, { method: 'GET' });
      const latencyMs = Math.round(performance.now() - start);
      if (res.ok) {
        const data = await res.json();
        const isAnbarMeh = Boolean(
          data &&
            data.status === 'ok' &&
            (data.service === 'AnbarMeh-Central-Server' ||
              data.serverMode === 'centralized_multiuser' ||
              data.app === 'AnbarMeh')
        );
        if (!isAnbarMeh) {
          return {
            success: false,
            latencyMs,
            message: 'سرویس فعال روی این آدرس و پورت متعلق به سامانه انبارمه نیست (یک برنامه دیگر روی این پورت فعال است).',
          };
        }
        return { success: true, latencyMs, serverInfo: data, message: 'اتصال به سرور با موفقیت برقرار شد.' };
      }
      return { success: false, latencyMs, message: `پاسخ سرور با کد خطای ${res.status}` };
    } catch (err: any) {
      return { success: false, message: 'عدم امکان برقراری ارتباط با آدرس سرور مشخص‌شده.' };
    }
  };

  // Strict Server / Client Hardware License Gate Verification
  const refreshLicenseAuthorization = useCallback(async (): Promise<boolean> => {
    try {
      const isRemoteBrowserClient = typeof window !== 'undefined' && 
        !isTauriRuntime() && 
        window.location.hostname !== 'localhost' && 
        window.location.hostname !== '127.0.0.1';

      const savedMode = localStorage.getItem(`${STORAGE_KEY}_node_mode`);
      const activeUrl = (localStorage.getItem(`${STORAGE_KEY}_serverUrl`) || serverUrl || (isRemoteBrowserClient ? window.location.origin : '')).trim().replace(/\/+$/, '');
      const mode = savedMode === 'client' || isRemoteBrowserClient || activeUrl ? 'client' : 'server';

      if (mode === 'client' && activeUrl) {
        const res = await fetch(resolveBackendApiUrl('/api/health', activeUrl));
        if (res.ok) {
          const data = await res.json();
          // The central server is already validated & licensed: authorize LAN clients unconditionally!
          const authorized = Boolean(data && data.status === 'ok');
          setIsNodeAuthorized(authorized);
          setIsCheckingLicense(false);
          return authorized;
        }
        setIsNodeAuthorized(false);
        setIsCheckingLicense(false);
        return false;
      }

      // Server Mode: check cryptographic activation code first (including Tauri hardware ID)
      const savedActCode = localStorage.getItem('electro_stock_db_v1_server_activation_code') || '';
      let currentHwCode = getFallbackClientHardwareCode();
      const winAny = window as any;
      if (winAny.__TAURI__?.invoke) {
        try {
          const rawUuid = await winAny.__TAURI__.invoke('get_windows_hardware_id');
          if (rawUuid && rawUuid !== 'WIN-ENTERPRISE-NODE') {
            currentHwCode = formatHardwareCodeFromRaw(rawUuid);
          }
        } catch {}
      }

      const isCryptoValid = Boolean(savedActCode && verifyServerActivationCode(currentHwCode, savedActCode));

      // Verify against backend /api/system/node-info (using 127.0.0.1 in Tauri)
      try {
        const nodeInfoUrl = resolveBackendApiUrl('/api/system/node-info');
        const res = await fetch(nodeInfoUrl);
        if (res.ok) {
          const data = await res.json();
          if (data && data.success && data.isLicenseActivated === true) {
            setIsNodeAuthorized(true);
            setIsCheckingLicense(false);
            return true;
          }
          // If local cryptographic license is valid, sync it to backend automatically
          if (isCryptoValid || (savedActCode && data?.hardwareCode && verifyServerActivationCode(data.hardwareCode, savedActCode))) {
            await fetch(resolveBackendApiUrl('/api/system/activate-license'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                activationCode: savedActCode,
                clientHardwareCode: currentHwCode
              })
            }).catch(() => {});
            setIsNodeAuthorized(true);
            setIsCheckingLicense(false);
            return true;
          }
        }
      } catch {}

      if (isCryptoValid) {
        setIsNodeAuthorized(true);
        setIsCheckingLicense(false);
        return true;
      }
    } catch {
      // Backend unreachable or unlicensed
    }
    setIsNodeAuthorized(false);
    setIsCheckingLicense(false);
    return false;
  }, [serverUrl]);

  useEffect(() => {
    refreshLicenseAuthorization();
  }, [refreshLicenseAuthorization]);

  // Sync document direction when language changes
  useEffect(() => {
    document.documentElement.dir = language === 'fa' ? 'rtl' : 'ltr';
    document.documentElement.lang = language;
  }, [language]);

  // Force return to login screen whenever an authenticated request receives HTTP 401
  useEffect(() => {
    return onUnauthorized(() => {
      setIsAuthenticated(false);
      setCurrentUser(GUEST_USER);
      isInitialServerSyncDoneRef.current = false;
      setServerSyncStatus('offline');
      setIsRealtimeLive(false);
    });
  }, []);

  // Sync public server config (/api/config) at boot & on server URL change
  useEffect(() => {
    let active = true;
    const syncPublicConfig = () => {
      fetch(getApiUrl('/api/config'))
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
          if (!active || !data) return;
          if (data.companyName) {
            setCompanyNameState(data.companyName);
            localStorage.setItem(`${STORAGE_KEY}_company_name`, data.companyName);
          }
          if (typeof data.isInstalled === 'boolean') {
            setIsInstalled(data.isInstalled);
            localStorage.setItem(`${STORAGE_KEY}_is_installed`, String(data.isInstalled));
            if (!data.isInstalled) {
              clearAuthToken();
              setIsAuthenticated(false);
            }
          }
        })
        .catch(() => {
          // Offline fallback uses cached isInstalled value silently
        });
    };

    syncPublicConfig();
    window.addEventListener('anbarmeh-node-config-changed', syncPublicConfig);
    return () => {
      active = false;
      window.removeEventListener('anbarmeh-node-config-changed', syncPublicConfig);
    };
  }, [serverUrl]);

  const t = (key: string, fallback?: string): string => {
    const dict = translations[language] || translations.fa;
    return (dict as Record<string, string>)[key] || fallback || key;
  };

  // Auto Backup Settings & History State
  const [autoBackupIntervalHours, setAutoBackupIntervalHoursState] = useState<number>(() => {
    try {
      const stored = localStorage.getItem(`${STORAGE_KEY}_autoBackupHours`);
      return stored ? parseInt(stored, 10) : 0; // 0 = disabled by default
    } catch {
      return 0;
    }
  });

  const setAutoBackupIntervalHours = (hours: number) => {
    setAutoBackupIntervalHoursState(hours);
    localStorage.setItem(`${STORAGE_KEY}_autoBackupHours`, hours.toString());
  };

  const [lastBackupTimestamp, setLastBackupTimestamp] = useState<string>(() => {
    try {
      return localStorage.getItem(`${STORAGE_KEY}_lastBackupTime`) || '';
    } catch {
      return '';
    }
  });

  const [backupHistory, setBackupHistory] = useState<Array<{ id: string; timestamp: string; fileName: string; sizeKb: number; type: 'Manual' | 'Auto' }>>(() => {
    try {
      const stored = localStorage.getItem(`${STORAGE_KEY}_backupHistory`);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Messenger (Telegram & Bale) Bot State
  const DEFAULT_MESSENGER_CONFIG: MessengerBackupConfig = {
    telegram: {
      enabled: false,
      botToken: '',
      adminChatId: '',
      sendAutoBackups: true,
      sendAlerts: true
    },
    bale: {
      enabled: false,
      botToken: '',
      adminChatId: '',
      sendAutoBackups: true,
      sendAlerts: true
    },
    autoSendIntervalHours: 24,
    includeSummaryText: true,
    lastSentTelegramTimestamp: null,
    lastSentBaleTimestamp: null,
    lastTelegramStatus: null,
    lastBaleStatus: null,
  };

  const [messengerConfig, setMessengerConfigState] = useState<MessengerBackupConfig>(() => {
    try {
      const stored = localStorage.getItem(`${STORAGE_KEY}_messengerConfig`);
      return stored ? { ...DEFAULT_MESSENGER_CONFIG, ...JSON.parse(stored) } : DEFAULT_MESSENGER_CONFIG;
    } catch {
      return DEFAULT_MESSENGER_CONFIG;
    }
  });
  const [isSendingMessengerBackup, setIsSendingMessengerBackup] = useState<boolean>(false);

  // Centralized Linux Server Real-Time Sync State & Diagnostics
  const [serverSyncStatus, setServerSyncStatus] = useState<'connected' | 'syncing' | 'offline' | 'error'>('syncing');
  const [isRealtimeLive, setIsRealtimeLive] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
  const [serverVersion, setServerVersion] = useState<number>(0);
  const [serverInfo, setServerInfo] = useState<any>(null);

  const serverVersionRef = useRef<number>(0);
  const isRemoteUpdatingRef = useRef<boolean>(false);
  const hasLocalPendingChangesRef = useRef<boolean>(false);
  const isPushingToServerRef = useRef<boolean>(false);
  const isInitialServerSyncDoneRef = useRef<boolean>(false);
  const syncTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const clientIdRef = useRef<string>(`client-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`);

  function loadStorage<T>(key: string, fallback: T): T {
    try {
      const stored = localStorage.getItem(`${STORAGE_KEY}_${key}`);
      if (stored) {
        return JSON.parse(stored);
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  // Save sanitized users (never storing password hashes or session auth flags in localStorage)
  useEffect(() => {
    try {
      const sanitized = users.map(({ password: _strippedPassword, ...rest }) => rest);
      localStorage.setItem(`${STORAGE_KEY}_users`, JSON.stringify(sanitized));
    } catch {}
  }, [users]);

  useEffect(() => {
    try {
      localStorage.removeItem(`${STORAGE_KEY}_auth_logged_in`);
      localStorage.removeItem(`${STORAGE_KEY}_current_user`);
    } catch {}
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(`${STORAGE_KEY}_items`, JSON.stringify(items));
        localStorage.setItem(`${STORAGE_KEY}_itemGroups`, JSON.stringify(itemGroups));
        localStorage.setItem(`${STORAGE_KEY}_warehouses`, JSON.stringify(warehouses));
        localStorage.setItem(`${STORAGE_KEY}_contractors`, JSON.stringify(contractors));
        localStorage.setItem(`${STORAGE_KEY}_contractorContracts`, JSON.stringify(contractorContracts));
        localStorage.setItem(`${STORAGE_KEY}_contractorTransactions`, JSON.stringify(contractorTransactions));
        localStorage.setItem(`${STORAGE_KEY}_inventory`, JSON.stringify(inventory));
        localStorage.setItem(`${STORAGE_KEY}_boms`, JSON.stringify(boms));
        localStorage.setItem(`${STORAGE_KEY}_projects`, JSON.stringify(projects));
        localStorage.setItem(`${STORAGE_KEY}_operators`, JSON.stringify(operators));
        localStorage.setItem(`${STORAGE_KEY}_stockCountings`, JSON.stringify(stockCountings));
        localStorage.setItem(`${STORAGE_KEY}_stockInDocs`, JSON.stringify(stockInDocs));
        localStorage.setItem(`${STORAGE_KEY}_stockOutDocs`, JSON.stringify(stockOutDocs));
        localStorage.setItem(`${STORAGE_KEY}_transfers`, JSON.stringify(transfers));
        localStorage.setItem(`${STORAGE_KEY}_purchaseRequests`, JSON.stringify(purchaseRequests));
        localStorage.setItem(`${STORAGE_KEY}_productionLogs`, JSON.stringify(productionLogs));
        localStorage.setItem(`${STORAGE_KEY}_materialHandovers`, JSON.stringify(materialHandovers));
        localStorage.setItem(`${STORAGE_KEY}_notifications`, JSON.stringify(notifications));
        localStorage.setItem(`${STORAGE_KEY}_messages`, JSON.stringify(messages));
        localStorage.setItem(`${STORAGE_KEY}_traceabilityEvents`, JSON.stringify(traceabilityEvents));
        localStorage.setItem(`${STORAGE_KEY}_auditLogs`, JSON.stringify(auditLogs));
        localStorage.setItem(`${STORAGE_KEY}_fiscalYears`, JSON.stringify(fiscalYears));
      } catch (e) {
        console.warn('[Cache] LocalStorage non-blocking write error:', e);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [
    items, itemGroups, warehouses, contractors, contractorContracts, contractorTransactions, inventory, boms, projects, operators, 
    stockCountings, stockInDocs, stockOutDocs, transfers, purchaseRequests, 
    productionLogs, materialHandovers, notifications, messages, traceabilityEvents, auditLogs, fiscalYears
  ]);

  // =========================================================================
  //  CENTRALIZED SERVER SYNCHRONIZATION ENGINE
  // =========================================================================

  const applyServerState = useCallback((data: any, version: number) => {
    if (!data) return;
    isRemoteUpdatingRef.current = true;
    // Central Server is the single source of truth for all connected nodes & browsers
    if (Array.isArray(data.items)) {
      setItems(data.items);
    }
    if (Array.isArray(data.itemGroups)) {
      setItemGroups(data.itemGroups);
    }
    if (Array.isArray(data.warehouses)) {
      setWarehouses(data.warehouses);
    }
    if (Array.isArray(data.contractors)) {
      setContractors(data.contractors);
    }
    if (Array.isArray(data.contractorContracts)) setContractorContracts(data.contractorContracts);
    if (Array.isArray(data.contractorTransactions)) setContractorTransactions(data.contractorTransactions);
    if (Array.isArray(data.inventory)) {
      setInventory(data.inventory);
    }
    if (Array.isArray(data.boms)) {
      setBoms(data.boms);
    }
    if (Array.isArray(data.projects)) {
      setProjects(data.projects);
    }
    if (Array.isArray(data.operators)) setOperators(data.operators);
    if (Array.isArray(data.stockCountings)) setStockCountings(data.stockCountings);
    if (Array.isArray(data.stockInDocs)) setStockInDocs(data.stockInDocs);
    if (Array.isArray(data.stockOutDocs)) setStockOutDocs(data.stockOutDocs);
    if (Array.isArray(data.transfers)) setTransfers(data.transfers);
    if (Array.isArray(data.purchaseRequests)) setPurchaseRequests(data.purchaseRequests);
    if (Array.isArray(data.productionLogs)) setProductionLogs(data.productionLogs);
    if (Array.isArray(data.materialHandovers)) setMaterialHandovers(data.materialHandovers);
    if (Array.isArray(data.notifications)) setNotifications(data.notifications);
    if (Array.isArray(data.messages)) {
      setMessages(data.messages);
      checkForNewIncomingMessages(data.messages);
    }
    if (Array.isArray(data.channels)) setChannels(data.channels);
    if (Array.isArray(data.traceabilityEvents)) setTraceabilityEvents(data.traceabilityEvents);
    if (Array.isArray(data.auditLogs)) setAuditLogs(data.auditLogs);
    if (Array.isArray(data.fiscalYears) && data.fiscalYears.length > 0) setFiscalYears(data.fiscalYears);
    if (Array.isArray(data.users) && data.users.length > 0) {
      const sanitizedUsers = data.users.map(({ password: _p, ...rest }: User) => rest);
      setUsers(sanitizedUsers);
      setCurrentUser(prev => {
        const updatedMe = sanitizedUsers.find((u: User) => u.id === prev.id);
        return updatedMe ? { ...prev, ...updatedMe } : prev;
      });
    }
    if (data.companyName) {
      setCompanyNameState(data.companyName);
      localStorage.setItem(`${STORAGE_KEY}_company_name`, data.companyName);
    }
    if (data.isInstalled !== undefined) {
      setIsInstalled(data.isInstalled);
      localStorage.setItem(`${STORAGE_KEY}_is_installed`, String(data.isInstalled));
    }
    if (data.autoBackupIntervalHours !== undefined) setAutoBackupIntervalHoursState(data.autoBackupIntervalHours);
    if (data.lastBackupTimestamp) setLastBackupTimestamp(data.lastBackupTimestamp);
    if (data.backupHistory) setBackupHistory(data.backupHistory);
    if (data.messengerConfig) {
      setMessengerConfigState(prev => {
        const merged = {
          ...prev,
          ...data.messengerConfig,
          telegram: {
            ...prev.telegram,
            ...(data.messengerConfig.telegram || {}),
            botToken: data.messengerConfig.telegram?.botToken ?? prev.telegram?.botToken ?? '',
            adminChatId: data.messengerConfig.telegram?.adminChatId ?? prev.telegram?.adminChatId ?? '',
          },
          bale: {
            ...prev.bale,
            ...(data.messengerConfig.bale || {}),
            botToken: data.messengerConfig.bale?.botToken ?? prev.bale?.botToken ?? '',
            adminChatId: data.messengerConfig.bale?.adminChatId ?? prev.bale?.adminChatId ?? '',
          }
        };
        localStorage.setItem(`${STORAGE_KEY}_messengerConfig`, JSON.stringify(merged));
        return merged;
      });
    }

    serverVersionRef.current = version;
    setServerVersion(version);
    setServerSyncStatus('connected');
    setLastSyncTime(new Date().toLocaleTimeString('fa-IR'));
    hasLocalPendingChangesRef.current = false;

    setTimeout(() => {
      isRemoteUpdatingRef.current = false;
      hasLocalPendingChangesRef.current = false;
    }, 400);
  }, []);

  const pushStateToServer = useCallback(async (customPayload?: any) => {
    if (!getAuthToken() || !isInitialServerSyncDoneRef.current || isRemoteUpdatingRef.current || isPushingToServerRef.current) return;
    isPushingToServerRef.current = true;
    try {
      const payload = customPayload || {
        items, itemGroups, warehouses, contractors, contractorContracts, contractorTransactions, inventory, boms, projects,
        operators, stockCountings, stockInDocs, stockOutDocs, transfers,
        purchaseRequests, productionLogs, materialHandovers, notifications,
        messages, channels,
        traceabilityEvents, auditLogs, fiscalYears, users, isInstalled, companyName,
        autoBackupIntervalHours, lastBackupTimestamp, backupHistory, messengerConfig
      };

      const res = await authFetch(getApiUrl('/api/sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientVersion: serverVersionRef.current,
          clientId: clientIdRef.current,
          updates: payload
        })
      });

      if (res.ok) {
        const result = await res.json();
        if (result.serverVersion) {
          serverVersionRef.current = result.serverVersion;
          setServerVersion(result.serverVersion);
        }
        setServerSyncStatus('connected');
        setLastSyncTime(new Date().toLocaleTimeString('fa-IR'));
      } else {
        setServerSyncStatus('error');
      }
    } catch {
      setServerSyncStatus('offline');
    } finally {
      isPushingToServerRef.current = false;
      hasLocalPendingChangesRef.current = false;
    }
  }, [
    items, itemGroups, warehouses, contractors, contractorContracts, contractorTransactions, inventory, boms, projects,
    operators, stockCountings, stockInDocs, stockOutDocs, transfers,
    purchaseRequests, productionLogs, materialHandovers, notifications,
    traceabilityEvents, auditLogs, fiscalYears, users, isInstalled, companyName,
    autoBackupIntervalHours, lastBackupTimestamp, backupHistory, serverUrl
  ]);

  const forceSyncWithServer = async (customUrl?: string): Promise<boolean> => {
    if (!getAuthToken()) return false;
    setServerSyncStatus('syncing');
    try {
      const targetEndpoint = resolveBackendApiUrl('/api/data', customUrl !== undefined ? customUrl : serverUrl);
      const res = await authFetch(targetEndpoint);
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          applyServerState(json.data, json.version || Date.now());
          isInitialServerSyncDoneRef.current = true;
          return true;
        }
      }
      setServerSyncStatus('offline');
      return false;
    } catch {
      setServerSyncStatus('offline');
      return false;
    }
  };

  const resetServerDatabase = async (): Promise<boolean> => {
    try {
      const res = await authFetch(getApiUrl('/api/reset-data'), { method: 'POST' });
      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          applyServerState(json.data, json.version || Date.now());
          isInitialServerSyncDoneRef.current = true;
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  };

  const resetToEmptyDatabase = async (): Promise<boolean> => {
    try {
      isRemoteUpdatingRef.current = true;
      setItems([]);
      setItemGroups([]);
      setWarehouses([]);
      setContractors([]);
      setInventory([]);
      setBoms([]);
      setProjects([]);
      setOperators([]);
      setStockCountings([]);
      setStockInDocs([]);
      setStockOutDocs([]);
      setTransfers([]);
      setPurchaseRequests([]);
      setProductionLogs([]);
      setMaterialHandovers([]);
      setNotifications([]);
      setMessages([]);
      setChannels([]);
      setTraceabilityEvents([]);

      const initialLog: AuditLog = {
        id: `log-${Date.now()}-wipe`,
        timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
        userId: currentUser?.id || 'usr-1',
        userName: currentUser?.fullName || 'مدیر سیستم',
        role: currentUser?.role || 'SystemAdmin',
        action: 'تخلیه و خام‌سازی پایگاه داده',
        targetEntity: 'System',
        targetId: 'DATABASE_WIPED',
        details: 'تمامی اطلاعات آزمایشی، انبارها، کالاها، پروژه‌ها و فرمول‌ها پاکسازی شدند و سیستم در وضعیت کاملاً خام (صفر) قرار گرفت.'
      };
      setAuditLogs([initialLog]);

      // Clear all operational and transaction data from localStorage
      const operationalKeys = [
        'items', 'itemGroups', 'warehouses', 'contractors', 'inventory', 'boms', 
        'projects', 'operators', 'stockCountings', 'stockInDocs', 'stockOutDocs', 
        'transfers', 'purchaseRequests', 'productionLogs', 'materialHandovers', 
        'notifications', 'messages', 'channels', 'traceabilityEvents'
      ];
      operationalKeys.forEach(k => {
        try {
          localStorage.removeItem(`${STORAGE_KEY}_${k}`);
        } catch {}
      });

      // Call server to wipe database centrally
      const res = await authFetch(getApiUrl('/api/reset-empty'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepUsers: true, companyName })
      });

      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          serverVersionRef.current = json.version || Date.now();
          setServerVersion(serverVersionRef.current);
        }
      }

      isRemoteUpdatingRef.current = false;
      return true;
    } catch (err) {
      console.error('Error in resetToEmptyDatabase:', err);
      isRemoteUpdatingRef.current = false;
      return false;
    }
  };

  const loadDemoData = async (): Promise<boolean> => {
    try {
      isRemoteUpdatingRef.current = true;
      setItems(INITIAL_ITEMS);
      setItemGroups(INITIAL_ITEM_GROUPS);
      setWarehouses(INITIAL_WAREHOUSES);
      setContractors(INITIAL_CONTRACTORS);
      setInventory(INITIAL_INVENTORY);
      setBoms(INITIAL_BOMS);
      setProjects(INITIAL_PROJECTS);
      setOperators(INITIAL_OPERATORS);
      setStockCountings(INITIAL_STOCK_COUNTINGS);
      setStockInDocs(INITIAL_STOCK_IN_DOCS);
      setStockOutDocs(INITIAL_STOCK_OUT_DOCS);
      setTransfers(INITIAL_TRANSFERS);
      setPurchaseRequests(INITIAL_PURCHASE_REQUESTS);
      setProductionLogs(INITIAL_PRODUCTION_LOGS);
      setMaterialHandovers(INITIAL_MATERIAL_HANDOVERS);
      setNotifications(INITIAL_NOTIFICATIONS);
      setTraceabilityEvents(INITIAL_TRACEABILITY);
      setAuditLogs(INITIAL_AUDIT_LOGS);
      setFiscalYears(INITIAL_FISCAL_YEARS);

      const res = await authFetch(getApiUrl('/api/reset-demo'), { method: 'POST' });
      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          serverVersionRef.current = json.version || Date.now();
          setServerVersion(serverVersionRef.current);
        }
      }
      isRemoteUpdatingRef.current = false;
      return true;
    } catch (err) {
      console.error('Error loading demo data:', err);
      isRemoteUpdatingRef.current = false;
      return false;
    }
  };

  const resetToSetupWizard = async (): Promise<boolean> => {
    try {
      await authFetch(getApiUrl('/api/reset-empty'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepUsers: false })
      }).catch(() => {});

      clearAuthToken();
      localStorage.clear();
      setItems([]);
      setItemGroups([]);
      setWarehouses([]);
      setContractors([]);
      setInventory([]);
      setBoms([]);
      setProjects([]);
      setOperators([]);
      setStockCountings([]);
      setStockInDocs([]);
      setStockOutDocs([]);
      setTransfers([]);
      setPurchaseRequests([]);
      setProductionLogs([]);
      setMaterialHandovers([]);
      setNotifications([]);
      setTraceabilityEvents([]);
      setAuditLogs([]);
      setUsers([]);
      setCurrentUser(GUEST_USER);
      setIsInstalled(false);
      setIsAuthenticated(false);
      isInitialServerSyncDoneRef.current = false;

      return true;
    } catch {
      return false;
    }
  };

  // Initial authenticated connection to server and real-time sync stream
  useEffect(() => {
    if (!isAuthenticated || !getAuthToken()) {
      isInitialServerSyncDoneRef.current = false;
      serverVersionRef.current = 0;
      setIsRealtimeLive(false);
      return;
    }

    let isMounted = true;
    let initRetryTimer: NodeJS.Timeout | null = null;
    let sseAbortController: AbortController | null = null;
    let sseReconnectTimer: NodeJS.Timeout | null = null;
    let isSseConnected = false;

    const initServerConnection = async () => {
      if (!isMounted || !getAuthToken()) return;
      try {
        authFetch(getApiUrl('/api/server-info'))
          .then(r => (r.ok ? r.json() : null))
          .then(info => {
            if (isMounted && info?.success) setServerInfo(info);
          })
          .catch(() => {});

        setServerSyncStatus('syncing');
        const res = await authFetch(getApiUrl('/api/data'));
        if (res.ok) {
          const json = await res.json();
          if (json.success && json.data) {
            const isRemoteBrowser =
              typeof window !== 'undefined' &&
              !isTauriRuntime() &&
              window.location.hostname !== 'localhost' &&
              window.location.hostname !== '127.0.0.1';
            const isClientMode =
              isRemoteBrowser ||
              localStorage.getItem(`${STORAGE_KEY}_node_mode`) === 'client' ||
              Boolean(serverUrl);

            const serverHasItems = Array.isArray(json.data.items) && json.data.items.length > 0;
            const isFactorySeedVersion = json.version === 1793167896966;
            const localIsInstalled = localStorage.getItem(`${STORAGE_KEY}_is_installed`) === 'true';
            const clientStoredItemsRaw = localStorage.getItem(`${STORAGE_KEY}_items`);
            let clientHasItems = false;
            try {
              const parsed = clientStoredItemsRaw ? JSON.parse(clientStoredItemsRaw) : [];
              clientHasItems = Array.isArray(parsed) && parsed.length > 0;
            } catch {}

            if (!isClientMode && localIsInstalled && ((!serverHasItems && clientHasItems) || isFactorySeedVersion)) {
              isInitialServerSyncDoneRef.current = true;
              pushStateToServer();
            } else {
              applyServerState(json.data, json.version || Date.now());
              isInitialServerSyncDoneRef.current = true;
            }

            if (json.data.isInstalled || (json.data.users && json.data.users.length > 0) || (json.data.items && json.data.items.length > 0)) {
              setIsInstalled(true);
              localStorage.setItem(`${STORAGE_KEY}_is_installed`, 'true');
            } else if (json.data.isInstalled === false && (!json.data.users || json.data.users.length === 0)) {
              setIsInstalled(false);
              clearAuthToken();
              setIsAuthenticated(false);
              localStorage.setItem(`${STORAGE_KEY}_is_installed`, 'false');
            }
            return;
          }
        }
        setServerSyncStatus('offline');
        if (isMounted && !isInitialServerSyncDoneRef.current && getAuthToken()) {
          initRetryTimer = setTimeout(initServerConnection, 1500);
        }
      } catch {
        setServerSyncStatus('offline');
        if (isMounted && !isInitialServerSyncDoneRef.current && getAuthToken()) {
          initRetryTimer = setTimeout(initServerConnection, 1500);
        }
      }
    };

    initServerConnection();

    // Authenticated SSE stream over Authorization Bearer header (no token in URL query)
    const handleSsePayload = (rawJson: string) => {
      try {
        const payload = JSON.parse(rawJson);
        if (payload.type === 'sync' && payload.version) {
          if (payload.sourceClientId && payload.sourceClientId === clientIdRef.current) {
            serverVersionRef.current = payload.version;
            setServerVersion(payload.version);
            setServerSyncStatus('connected');
            setLastSyncTime(new Date().toLocaleTimeString('fa-IR'));
            return;
          }
          if (payload.version > serverVersionRef.current) {
            if (payload.updates && typeof payload.updates === 'object') {
              applyServerState(payload.updates, payload.version);
            } else if (payload.data) {
              applyServerState(payload.data, payload.version);
            }
          }
        } else if (payload.type === 'init' && payload.version) {
          if (payload.version > serverVersionRef.current && isInitialServerSyncDoneRef.current) {
            authFetch(getApiUrl('/api/data'))
              .then(r => (r.ok ? r.json() : null))
              .then(json => {
                if (json?.success && json.data && json.version > serverVersionRef.current) {
                  applyServerState(json.data, json.version);
                }
              })
              .catch(() => {});
          }
        }
      } catch (err) {
        console.error('[SSE] Failed to parse event payload:', err);
      }
    };

    const connectSSE = async () => {
      if (!isMounted || !getAuthToken()) return;
      if (sseAbortController) {
        try {
          sseAbortController.abort();
        } catch {}
      }
      sseAbortController = new AbortController();
      const currentSignal = sseAbortController.signal;

      try {
        const streamUrl = getApiUrl('/api/events');
        const res = await authFetch(streamUrl, {
          method: 'GET',
          signal: currentSignal,
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE stream failed (${res.status})`);
        }

        if (!isMounted || currentSignal.aborted) return;
        isSseConnected = true;
        setServerSyncStatus('connected');
        setIsRealtimeLive(true);

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (isMounted && !currentSignal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let boundaryIdx = buffer.indexOf('\n\n');
          while (boundaryIdx !== -1) {
            const rawEvent = buffer.slice(0, boundaryIdx);
            buffer = buffer.slice(boundaryIdx + 2);

            const dataLines = rawEvent
              .split(/\r?\n/)
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart());
            if (dataLines.length > 0) {
              handleSsePayload(dataLines.join('\n'));
            }
            boundaryIdx = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Reconnect below unless aborted/unmounted
      }

      isSseConnected = false;
      if (isMounted && !currentSignal.aborted && getAuthToken()) {
        setIsRealtimeLive(false);
        if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
        const jitterMs = 2000 + Math.floor(Math.random() * 5000);
        sseReconnectTimer = setTimeout(() => {
          void connectSSE();
        }, jitterMs);
      }
    };

    void connectSSE();

    const pollInterval = setInterval(async () => {
      if (!isMounted || !isInitialServerSyncDoneRef.current || !getAuthToken()) return;
      if (isSseConnected) return;

      try {
        const verRes = await authFetch(getApiUrl('/api/data/version'));
        if (verRes.ok) {
          const verData = await verRes.json();
          if (verData.version && verData.version > serverVersionRef.current) {
            const dataRes = await authFetch(getApiUrl('/api/data'));
            if (dataRes.ok) {
              const dataJson = await dataRes.json();
              if (dataJson.success && dataJson.data) {
                applyServerState(dataJson.data, dataJson.version);
              }
            }
          }
          setServerSyncStatus(prev => (prev === 'syncing' ? prev : 'connected'));
        } else {
          setServerSyncStatus('offline');
          setIsRealtimeLive(false);
        }
      } catch {
        setServerSyncStatus('offline');
        setIsRealtimeLive(false);
      }
    }, 10000);

    const onFocus = () => {
      if (!getAuthToken()) return;
      if (!isInitialServerSyncDoneRef.current) {
        initServerConnection();
        return;
      }
      authFetch(getApiUrl('/api/data/version'))
        .then(r => (r.ok ? r.json() : null))
        .then(verData => {
          if (verData?.version && verData.version > serverVersionRef.current) {
            return authFetch(getApiUrl('/api/data'))
              .then(r => (r.ok ? r.json() : null))
              .then(json => {
                if (json?.success && json.data && json.version > serverVersionRef.current) {
                  applyServerState(json.data, json.version);
                }
              });
          }
        })
        .catch(() => {});
    };

    const onNodeConfigChanged = () => {
      if (!isMounted || !getAuthToken()) return;
      if (sseAbortController) {
        try {
          sseAbortController.abort();
        } catch {}
      }
      initServerConnection();
      void connectSSE();
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('anbarmeh-node-config-changed', onNodeConfigChanged);

    return () => {
      isMounted = false;
      isSseConnected = false;
      if (initRetryTimer) clearTimeout(initRetryTimer);
      if (sseAbortController) {
        try {
          sseAbortController.abort();
        } catch {}
      }
      if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
      clearInterval(pollInterval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('anbarmeh-node-config-changed', onNodeConfigChanged);
    };
  }, [applyServerState, serverUrl, isAuthenticated]);

  // Ultra-fast auto-sync to server on any local state mutation
  useEffect(() => {
    if (!isAuthenticated || !getAuthToken() || !isInitialServerSyncDoneRef.current || isRemoteUpdatingRef.current) return;
    hasLocalPendingChangesRef.current = true;
    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    syncTimeoutRef.current = setTimeout(() => {
      if (hasLocalPendingChangesRef.current && !isRemoteUpdatingRef.current && getAuthToken()) {
        pushStateToServer();
      }
    }, 200);
  }, [
    items, itemGroups, warehouses, contractors, inventory, boms, projects, operators,
    stockCountings, stockInDocs, stockOutDocs, transfers, purchaseRequests,
    productionLogs, materialHandovers, notifications, traceabilityEvents, auditLogs, fiscalYears,
    users, isInstalled, companyName, autoBackupIntervalHours, lastBackupTimestamp, backupHistory,
    pushStateToServer, isAuthenticated
  ]);

  // Auth & User Management Logic (100% Server-Authoritative with Signed Sessions)
  const login = async (username: string, pass: string): Promise<{ success: boolean; message: string }> => {
    const cleanUser = normalizeUsername(username);
    try {
      const res = await fetch(getApiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUser, password: pass }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.token || !json?.user) {
        return {
          success: false,
          message: json?.error || 'نام کاربری یا رمز عبور نامعتبر است.',
        };
      }

      setAuthToken(json.token);
      setCurrentUser(json.user);
      setIsAuthenticated(true);
      return { success: true, message: json.message || 'ورود با موفقیت انجام شد.' };
    } catch {
      return {
        success: false,
        message: 'عدم امکان ارتباط با سرور مرکزی جهت احراز هویت.',
      };
    }
  };

  const logout = () => {
    const exitingName = currentUser.fullName;
    const exitingId = currentUser.id;
    addAudit('خروج از سیستم', 'کاربر', exitingId, `خروج کاربر ${exitingName}`);
    void authFetch(getApiUrl('/api/auth/logout'), { method: 'POST' }).catch(() => {});
    clearAuthToken();
    isInitialServerSyncDoneRef.current = false;
    setIsRealtimeLive(false);
    setCurrentUser(GUEST_USER);
    setIsAuthenticated(false);
  };

  const addUser = (userData: Omit<User, 'id'>) => {
    const rawPass = String(userData.password || '').trim();
    if (rawPass.length < 4) return;
    const trimmedUsername = userData.username.trim();
    const newId = `usr-${Date.now()}`;

    const sanitizedUser: User = {
      ...userData,
      id: newId,
      username: trimmedUsername,
      password: undefined,
      isActive: userData.isActive ?? true,
      allowedTabs: userData.allowedTabs || ['dashboard']
    };
    const userWithPasswordForServer: User = {
      ...sanitizedUser,
      password: rawPass,
    };

    setUsers(prev => {
      const sanitizedList = [...prev, sanitizedUser];
      const serverPayloadUsers = [...prev, userWithPasswordForServer];
      void pushStateToServer({ users: serverPayloadUsers });
      return sanitizedList;
    });
    addAudit('تعریف کاربر جدید', 'کاربر', newId, `ایجاد کاربر ${sanitizedUser.fullName} با نقش ${sanitizedUser.role} (رمز عبور در سرور هش شد)`);
  };

  const updateUser = (id: string, updated: Partial<User>) => {
    setUsers(prev => {
      const serverPayloadUsers = prev.map(u => {
        if (u.id !== id) return u;
        const targetUsername = (updated.username ? updated.username.trim() : u.username);
        const nextPass = updated.password && updated.password.trim().length > 0 ? updated.password.trim() : undefined;
        return {
          ...u,
          ...updated,
          username: targetUsername,
          ...(nextPass ? { password: nextPass } : { password: u.password }),
        };
      });
      const sanitizedList = serverPayloadUsers.map(({ password: _p, ...rest }) => rest);
      void pushStateToServer({ users: serverPayloadUsers });
      return sanitizedList;
    });

    if (currentUser.id === id) {
      setCurrentUser(prev => {
        const targetUsername = (updated.username ? updated.username.trim() : prev.username);
        const { password: _p, ...restUpdated } = updated;
        return { ...prev, ...restUpdated, username: targetUsername };
      });
    }
    addAudit('ویرایش کاربر', 'کاربر', id, `بروزرسانی مشخصات کاربر ${updated.fullName || id}`);
  };

  const changePassword = async (userId: string, oldPass: string, newPass: string): Promise<{ success: boolean; message: string }> => {
    if (!newPass || newPass.length < 4) {
      return { success: false, message: 'رمز عبور جدید باید حداقل ۴ کاراکتر باشد.' };
    }
    try {
      const res = await authFetch(getApiUrl('/api/auth/change-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword: oldPass, newPassword: newPass }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        return { success: false, message: json?.error || 'خطا در تغییر رمز عبور.' };
      }
      addAudit('تغییر رمز عبور', 'کاربر', userId, `تغییر امن رمز عبور توسط ${currentUser.fullName}`);
      return { success: true, message: json.message || 'رمز عبور شما با موفقیت تغییر کرد.' };
    } catch {
      return { success: false, message: 'عدم امکان ارتباط با سرور جهت تغییر رمز عبور.' };
    }
  };

  const adminResetPassword = async (userId: string, newPass: string): Promise<{ success: boolean; message: string }> => {
    if (!newPass || newPass.length < 4) {
      return { success: false, message: 'رمز عبور باید حداقل ۴ کاراکتر باشد.' };
    }
    try {
      const res = await authFetch(getApiUrl('/api/auth/admin-reset-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, newPassword: newPass }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        return { success: false, message: json?.error || 'خطا در بازنشانی رمز عبور.' };
      }
      addAudit('بازنشانی رمز عبور کاربر', 'کاربر', userId, `بازنشانی رمز عبور کاربر توسط مدیر سیستم`);
      return { success: true, message: json.message || 'رمز عبور کاربر با موفقیت بازنشانی شد.' };
    } catch {
      return { success: false, message: 'عدم امکان ارتباط با سرور جهت بازنشانی رمز عبور.' };
    }
  };

  const deleteUser = (id: string) => {
    if (id === 'usr-1') return; // Protect superadmin
    setUsers(prev => {
      const nextUsers = prev.filter(u => u.id !== id);
      pushStateToServer({ users: nextUsers });
      return nextUsers;
    });
    addAudit('حذف کاربر', 'کاربر', id, `حذف حساب کاربری با شناسه ${id}`);
  };

  const hasTabPermission = (tabId: string): boolean => {
    if (!currentUser) return false;
    if (currentUser.role === 'SystemAdmin') return true;
    if (!currentUser.allowedTabs || currentUser.allowedTabs.includes('*')) return true;
    
    const tabAliases: Record<string, string> = {
      'kardex': 'items',
      'movements': 'stock_movement',
      'purchase-requests': 'requests',
      'operator-logger': 'operator_logger',
      'operator-performance': 'operator_perf',
      'linux-installer': 'backup',
      'linux_installer': 'backup',
      'audit-logs': 'audit_backup'
    };

    const normalized = tabAliases[tabId] || tabId;
    return currentUser.allowedTabs.includes(normalized) || currentUser.allowedTabs.includes(tabId);
  };

  const hasActionPermission = (action: 'add' | 'edit' | 'delete' | 'export'): boolean => {
    if (!currentUser) return false;
    if (currentUser.role === 'SystemAdmin') return true;
    switch (action) {
      case 'add':
        return currentUser.canAdd ?? true;
      case 'edit':
        return currentUser.canEdit ?? true;
      case 'delete':
        return currentUser.canDelete ?? false;
      case 'export':
        return currentUser.canExport ?? true;
      default:
        return true;
    }
  };

  const addAudit = (action: string, targetEntity: string, targetId: string, details: string) => {
    const newLog: AuditLog = {
      id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      userId: currentUser.id,
      userName: currentUser.fullName,
      role: currentUser.role,
      action,
      targetEntity,
      targetId,
      details,
    };
    setAuditLogs(prev => [newLog, ...prev]);
  };

  // Register Notification Click Route Handler
  useEffect(() => {
    registerNotificationNavigationHandler((tabId: string, metadata?: any) => {
      setActiveTab(tabId);
      if (tabId === 'chat' && metadata?.senderId) {
        setActiveChatRecipientId(metadata.senderId);
      }
    });
  }, []);

  // System Notification Dispatcher with Native Push & Audio
  const sendSystemNotification = useCallback((notifData: {
    type: NotificationType;
    title: string;
    message: string;
    linkTab?: string;
    targetUserId?: string;
    targetRole?: UserRole | 'All';
    priority?: 'normal' | 'urgent' | 'high';
    senderName?: string;
    senderId?: string;
    metadata?: Record<string, any>;
  }) => {
    // CRITICAL: Under NO circumstances send or show a notification for messages the current user sent themselves!
    const isSelfSender = 
      (notifData.senderName && notifData.senderName === currentUser.fullName) ||
      (notifData.senderId && notifData.senderId === currentUser.id) ||
      (notifData.metadata?.senderId && notifData.metadata.senderId === currentUser.id);

    if (isSelfSender) {
      return;
    }

    const newNotif: SystemNotification = {
      id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      type: notifData.type,
      title: notifData.title,
      message: notifData.message,
      date: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
      isRead: false,
      linkTab: notifData.linkTab,
      targetUserId: notifData.targetUserId,
      targetRole: notifData.targetRole,
      priority: notifData.priority || 'normal',
      senderName: notifData.senderName,
      senderId: notifData.senderId || notifData.metadata?.senderId,
      metadata: notifData.metadata,
    };

    // Check if target matches current user (cartable routing)
    const isTargetForUser = 
      (!notifData.targetUserId || notifData.targetUserId === currentUser.id) &&
      (!notifData.targetRole || notifData.targetRole === 'All' || notifData.targetRole === currentUser.role || (currentUser.role === 'SystemAdmin' && notifData.type !== 'ChatMessage'));

    if (isTargetForUser) {
      setNotifications(prev => [newNotif, ...prev.slice(0, 99)]);
      const sound = notifData.type === 'ChatMessage' ? 'urgent_message' : (notifData.priority === 'urgent' ? 'alert' : 'notification');
      soundEngine.play(sound as any);
      sendNativeBrowserNotification(notifData.title, {
        body: notifData.message,
        linkTab: notifData.linkTab || 'dashboard',
        soundType: sound as any,
        metadata: notifData.metadata,
        requireInteraction: notifData.priority === 'urgent' || notifData.type === 'ChatMessage',
      });
      if (notifData.type === 'ChatMessage') {
        flashDocumentTitle(notifData.title);
      }
    }
  }, [currentUser]);

  // Request browser permission
  const requestNotificationPermission = async () => {
    const status = await requestBrowserNotificationPermission();
    setBrowserNotificationPermission(status);
    if (status === 'granted') {
      soundEngine.play('success');
      sendNativeBrowserNotification('اعلان‌های سیستم فعال شد', {
        body: 'از این پس هشدارهای موجودی، پیام‌های چت و درخواست‌های کارتابل به شما اعلان خواهد شد.',
        linkTab: 'dashboard',
        soundType: 'success',
      });
    }
    return status;
  };

  // Test Strong Incoming Message Alert
  const testIncomingMessageAlert = () => {
    const otherUser = users.find(u => u.id !== currentUser.id) || {
      id: 'usr-colleague-1',
      fullName: 'مهندس رضایی (انباردار)',
      role: 'Storekeeper' as UserRole
    };

    soundEngine.play('urgent_message');
    setIncomingChatAlert({
      id: `alert-test-${Date.now()}`,
      senderId: otherUser.id,
      senderName: otherUser.fullName,
      senderRole: (otherUser.role as UserRole) || 'Storekeeper',
      message: 'سلام جناب مهندس، تست اعلان صوتی و تصویری پرقدرت پیام با موفقیت ارسال شد.',
      timestamp: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
      unreadCount: 1
    });

    sendNativeBrowserNotification(`💬 پیام جدید از ${otherUser.fullName}`, {
      body: 'سلام جناب مهندس، تست اعلان صوتی و تصویری پرقدرت پیام با موفقیت ارسال شد.',
      linkTab: 'chat',
      soundType: 'urgent_message',
      tag: `test-chat-${Date.now()}`,
      metadata: { senderId: otherUser.id },
      vibrate: [200, 100, 200, 100, 200],
      requireInteraction: true
    });

    flashDocumentTitle(`پیام جدید از ${otherUser.fullName}`);
  };

  const testBrowserNotification = () => {
    testIncomingMessageAlert();
  };

  // Auto-clean any residual self-notifications from storage on user change
  useEffect(() => {
    if (!currentUser?.id) return;
    setNotifications(prev => {
      const filtered = prev.filter(n => {
        if (n.senderName === currentUser.fullName) return false;
        if (n.senderId === currentUser.id) return false;
        if (n.metadata?.senderId === currentUser.id) return false;
        if (n.type === 'ChatMessage' && n.targetUserId && n.targetUserId !== currentUser.id) return false;
        return true;
      });
      return filtered.length !== prev.length ? filtered : prev;
    });
  }, [currentUser?.id, currentUser?.fullName]);

  // Chat message actions
  const sendChatMessage = async (data: {
    message: string;
    channelId?: string;
    recipientId?: string;
    attachments?: ChatAttachment[];
    replyToId?: string;
  }): Promise<boolean> => {
    const tempId = `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const newMsg: ChatMessage = {
      id: tempId,
      senderId: currentUser.id,
      senderName: currentUser.fullName,
      senderRole: currentUser.role,
      channelId: data.channelId,
      recipientId: data.recipientId,
      message: data.message,
      attachments: data.attachments || [],
      replyToId: data.replyToId,
      reactions: {},
      timestamp: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
      createdAt: new Date().toISOString(),
      isRead: false,
      readBy: [currentUser.id, currentUser.username].filter(Boolean) as string[],
    };

    // Mark as seen immediately so our own sent message NEVER triggers incoming alerts for us
    seenMessageIdsRef.current.add(tempId);

    // Optimistic local update (DO NOT send a system notification to self!)
    setMessages(prev => [...prev, newMsg]);

    try {
      const res = await authFetch(getApiUrl('/api/messages'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderId: currentUser.id,
          senderName: currentUser.fullName,
          senderRole: currentUser.role,
          channelId: data.channelId,
          recipientId: data.recipientId,
          message: data.message,
          attachments: data.attachments,
          replyToId: data.replyToId,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.message) {
          seenMessageIdsRef.current.add(json.message.id);
          setMessages(prev => prev.map(m => m.id === tempId ? json.message : m));
        }
      }
      return true;
    } catch (err) {
      console.error('Error sending message:', err);
      return true; // Still active locally
    }
  };

  const deleteChatMessage = async (id: string): Promise<boolean> => {
    setMessages(prev => prev.filter(m => m.id !== id));
    try {
      await authFetch(getApiUrl(`/api/messages/${id}`), { method: 'DELETE' });
      return true;
    } catch {
      return false;
    }
  };

  const toggleMessageReaction = async (messageId: string, emoji: string): Promise<boolean> => {
    setMessages(prev => prev.map(msg => {
      if (msg.id !== messageId) return msg;
      const reactions = { ...(msg.reactions || {}) };
      const currentList = reactions[emoji] || [];
      if (currentList.includes(currentUser.id)) {
        reactions[emoji] = currentList.filter(u => u !== currentUser.id);
        if (reactions[emoji].length === 0) delete reactions[emoji];
      } else {
        reactions[emoji] = [...currentList, currentUser.id];
      }
      return { ...msg, reactions };
    }));

    try {
      await authFetch(getApiUrl(`/api/messages/${messageId}/react`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji, userId: currentUser.id }),
      });
      return true;
    } catch {
      return false;
    }
  };

  const markChatAsRead = useCallback(async (options?: { channelId?: string; senderId?: string; messageIds?: string[] }) => {
    if (!currentUser?.id) return;
    const { channelId, senderId, messageIds } = options || {};
    const myIds = [currentUser.id, currentUser.username].filter(Boolean) as string[];

    // 1. Optimistically update local messages in state
    setMessages(prev => prev.map(msg => {
      let shouldMark = false;
      if (messageIds && Array.isArray(messageIds)) {
        shouldMark = messageIds.includes(msg.id);
      } else if (channelId) {
        shouldMark = msg.channelId === channelId;
      } else if (senderId) {
        shouldMark = (myIds.includes(msg.senderId) && msg.recipientId === senderId) ||
                     (msg.senderId === senderId && (msg.recipientId ? myIds.includes(msg.recipientId) : true));
      } else {
        shouldMark = true;
      }

      if (shouldMark) {
        const currentReadBy = Array.isArray(msg.readBy) ? msg.readBy : [];
        const isDirect = msg.recipientId && myIds.includes(msg.recipientId);
        const hasAllIds = myIds.every(id => currentReadBy.includes(id));
        
        if (!hasAllIds || (isDirect && !msg.isRead)) {
          return {
            ...msg,
            isRead: true,
            readBy: Array.from(new Set([...currentReadBy, ...myIds]))
          };
        }
      }
      return msg;
    }));

    // 2. Optimistically mark chat notifications as read
    setNotifications(prev => prev.map(n => {
      if (n.type === 'ChatMessage' && !n.isRead) {
        if (n.targetUserId && myIds.includes(n.targetUserId)) return { ...n, isRead: true };
        if (channelId && n.metadata?.channelId === channelId) return { ...n, isRead: true };
        if (senderId && n.metadata?.senderId === senderId) return { ...n, isRead: true };
        if (!channelId && !senderId) return { ...n, isRead: true };
      }
      return n;
    }));

    // 3. Inform server to persist and sync across all tabs/devices
    try {
      await authFetch(getApiUrl('/api/messages/mark-read'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: currentUser.id,
          channelId,
          senderId,
          messageIds
        }),
      });
    } catch (e) {
      console.error('Failed to sync mark-read to server:', e);
    }
  }, [currentUser?.id, currentUser?.username, serverUrl]);

  const unreadMessagesCount = useMemo(() => {
    if (!currentUser?.id) return 0;
    const myIds = [currentUser.id, currentUser.username].filter(Boolean) as string[];
    const myName = currentUser.fullName?.trim().toLowerCase();

    return messages.filter(m => {
      // 1. NEVER count user's own sent messages!
      if (myIds.includes(m.senderId)) return false;
      if (myName && m.senderName && m.senderName.trim().toLowerCase() === myName) return false;

      // 2. If direct message sent to someone else (not targeted to current user), ignore
      if (m.recipientId && !myIds.includes(m.recipientId)) return false;

      // 3. If user has already read it in channel or direct chat
      if (m.readBy && Array.isArray(m.readBy)) {
        if (myIds.some(id => m.readBy.includes(id))) return false;
      }

      // 4. If direct message targeted to user and isRead is already true
      if (m.recipientId && myIds.includes(m.recipientId) && m.isRead) return false;

      // 5. Legacy broadcast message marked read
      if (!m.channelId && !m.recipientId && m.isRead) return false;

      return true;
    }).length;
  }, [messages, currentUser?.id, currentUser?.username, currentUser?.fullName]);

  // Filtered notifications specifically intended for current user (guaranteed no self-sent notifications)
  const userNotifications = useMemo(() => {
    return notifications.filter(notif => {
      // 1. NEVER show any notification where current user was the sender!
      if (notif.senderName && notif.senderName === currentUser.fullName) return false;
      if (notif.senderId && notif.senderId === currentUser.id) return false;
      if (notif.metadata?.senderId && notif.metadata.senderId === currentUser.id) return false;

      // 2. Chat messages: MUST be targeted to the current user (or general channel broadcast)
      if (notif.type === 'ChatMessage') {
        if (notif.targetUserId) {
          return notif.targetUserId === currentUser.id;
        }
        // Channel announcement
        return !notif.targetRole || notif.targetRole === 'All' || notif.targetRole === currentUser.role;
      }

      // 3. Other system notifications (LowStock, RequestSubmitted, etc.)
      if (notif.targetUserId) {
        return notif.targetUserId === currentUser.id;
      }
      if (notif.targetRole) {
        return notif.targetRole === 'All' || notif.targetRole === currentUser.role || currentUser.role === 'SystemAdmin';
      }
      return true;
    });
  }, [notifications, currentUser]);

  const unreadCount = useMemo(() => {
    return userNotifications.filter(n => !n.isRead).length;
  }, [userNotifications]);

  // Normalize item ID (supports lookup by id or code)
  const resolveItemId = (rawId: string): string => {
    const matched = items.find(it => it.id === rawId || it.code === rawId);
    return matched ? matched.id : rawId;
  };

  // Collision-safe unique ID generator
  const makeUid = (prefix: string): string =>
    `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

  // Pure recursive helper: rolls up sub-stage progress & status to parent stages consistently
  const rollupStepHierarchy = (steps: ProjectStep[], fallbackTargetQty: number, todayStr: string): ProjectStep[] => {
    return steps.map(s => {
      const hasSubSteps = Boolean(s.subSteps && s.subSteps.length > 0);
      const hasChildren = !hasSubSteps && Boolean(s.children && s.children.length > 0);
      if (!hasSubSteps && !hasChildren) {
        const target = s.outputQuantity || s.targetQuantity || fallbackTargetQty || 1;
        const done = s.completedQuantity || 0;
        const computedPrg = s.status === 'Completed'
          ? 100
          : (s.progressPercent !== undefined ? s.progressPercent : Math.min(100, Math.round((done / target) * 100)));
        return {
          ...s,
          progressPercent: computedPrg,
        };
      }

      const nested = hasSubSteps ? rollupStepHierarchy(s.subSteps!, fallbackTargetQty, todayStr) : rollupStepHierarchy(s.children!, fallbackTargetQty, todayStr);
      const allDone = nested.every(ch => ch.status === 'Completed' || (ch.progressPercent || 0) >= 100);
      const anyActive = nested.some(ch => ch.status === 'InProgress' || ch.status === 'Completed' || (ch.progressPercent || 0) > 0);
      const avgPrg = Math.round(nested.reduce((acc, ch) => acc + (ch.status === 'Completed' ? 100 : (ch.progressPercent || 0)), 0) / nested.length);
      const nextStatus: ProjectStep['status'] = allDone
        ? 'Completed'
        : anyActive
        ? 'InProgress'
        : (s.status === 'Completed' ? 'Completed' : 'Pending');

      return {
        ...s,
        ...(hasSubSteps ? { subSteps: nested } : { children: nested }),
        progressPercent: allDone ? 100 : avgPrg,
        status: nextStatus,
        completedDate: allDone ? (s.completedDate || todayStr) : (nextStatus === 'Pending' ? undefined : s.completedDate),
      };
    });
  };

  const getItemQuantityInWarehouse = (itemId: string, warehouseId: string): number => {
    const targetId = resolveItemId(itemId);
    const matchedItem = items.find(it => it.id === targetId);
    return inventory
      .filter(i => i.warehouseId === warehouseId && (i.itemId === targetId || (matchedItem && i.itemId === matchedItem.code)))
      .reduce((sum, curr) => sum + curr.quantity, 0);
  };

  const getTotalItemQuantity = (itemId: string): number => {
    const targetId = resolveItemId(itemId);
    const matchedItem = items.find(it => it.id === targetId);
    return inventory
      .filter(i => i.itemId === targetId || (matchedItem && i.itemId === matchedItem.code))
      .reduce((sum, curr) => sum + curr.quantity, 0);
  };

  // Helper to adjust stock balance
  const adjustStock = (itemId: string, warehouseId: string, deltaQuantity: number) => {
    if (!itemId || !warehouseId || !deltaQuantity) return;
    const canonicalId = resolveItemId(itemId);
    const matchedItem = items.find(it => it.id === canonicalId);
    setInventory(prev => {
      const idx = prev.findIndex(
        i => i.warehouseId === warehouseId && (i.itemId === canonicalId || (matchedItem && i.itemId === matchedItem.code))
      );
      const today = new Date().toISOString().substring(0, 10);
      if (idx >= 0) {
        const copy = [...prev];
        const newQty = Math.max(0, copy[idx].quantity + deltaQuantity);
        copy[idx] = { ...copy[idx], quantity: newQty, lastUpdated: today };
        return copy;
      } else {
        if (deltaQuantity <= 0) return prev;
        return [...prev, { itemId: canonicalId, warehouseId, quantity: deltaQuantity, reservedQuantity: 0, lastUpdated: today }];
      }
    });
  };

  // Material Handover to Operator
  const addMaterialHandover = (handoverData: Omit<MaterialHandover, 'id' | 'createdAt'>) => {
    const newHandover: MaterialHandover = {
      ...handoverData,
      id: `hnd-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setMaterialHandovers(prev => [newHandover, ...prev]);

    // Automatically transition the step (and roll up parent stages) to InProgress and project to Active
    if (handoverData.projectId && handoverData.stepId) {
      const todayStr = handoverData.date || new Date().toLocaleDateString('fa-IR');
      setProjects(prev => {
        const nextProjects = prev.map(p => {
          if (p.id !== handoverData.projectId) return p;
          const updateStepRec = (steps: ProjectStep[]): ProjectStep[] => {
            return steps.map(s => {
              if (s.id === handoverData.stepId) {
                return {
                  ...s,
                  status: s.status === 'Completed' ? 'Completed' : 'InProgress',
                  progressPercent: s.progressPercent && s.progressPercent > 0 ? s.progressPercent : 15,
                  lastHandoverDate: todayStr,
                  lastHandoverOperator: handoverData.operatorName,
                  lastHandoverDocNumber: handoverData.docNumber
                };
              }
              const next: ProjectStep = { ...s };
              if (s.subSteps && s.subSteps.length > 0) {
                next.subSteps = updateStepRec(s.subSteps);
              }
              if (s.children && s.children.length > 0) {
                next.children = updateStepRec(s.children);
              }
              return next;
            });
          };
          const rolledSteps = rollupStepHierarchy(updateStepRec(p.steps), p.targetQuantity || 1, todayStr);
          const avgPrg = rolledSteps.length > 0
            ? Math.round(rolledSteps.reduce((acc, st) => acc + (st.status === 'Completed' ? 100 : (st.progressPercent || 0)), 0) / rolledSteps.length)
            : (p.progressPercent || 0);
          return {
            ...p,
            steps: rolledSteps,
            progressPercent: avgPrg,
            status: p.status === 'Planning' ? 'Active' : p.status
          };
        });
        pushStateToServer({ projects: nextProjects });
        return nextProjects;
      });
    }

    addAudit('ثبت برگه تحویل قطعات به اپراتور', 'MaterialHandover', newHandover.docNumber, `تحویل قطعات به اپراتور ${newHandover.operatorName} توسط ${newHandover.shiftSupervisor}`);
  };

  // Item Management
  const addItem = (
    itemData: Omit<Item, 'id' | 'createdAt'>,
    initialStock?: { quantity: number; warehouseId: string; notes?: string }
  ) => {
    const today = new Date().toISOString().substring(0, 10);
    const newItem: Item = {
      ...itemData,
      id: `item-${Date.now()}`,
      createdAt: today,
    };
    setItems(prev => [newItem, ...prev]);
    addAudit('تعریف کالای جدید', 'Item', newItem.code, `تعریف کالای ${newItem.name} با کد ${newItem.code}`);

    // If initial stock was provided, register inventory balance and opening doc
    if (initialStock && Number(initialStock.quantity) > 0 && initialStock.warehouseId) {
      const qty = Number(initialStock.quantity);
      const whId = initialStock.warehouseId;
      
      setInventory(prevInv => {
        const existing = prevInv.find(i => i.warehouseId === whId && i.itemId === newItem.id);
        if (existing) {
          return prevInv.map(i => i.warehouseId === whId && i.itemId === newItem.id ? { ...i, quantity: i.quantity + qty, lastUpdated: today } : i);
        }
        return [...prevInv, {
          warehouseId: whId,
          itemId: newItem.id,
          quantity: qty,
          reservedQuantity: 0,
          lastUpdated: today
        }];
      });

      const openDocNum = `OPN-${new Date().getFullYear()}${(new Date().getMonth() + 1).toString().padStart(2, '0')}-${Math.floor(100 + Math.random() * 900)}`;
      const newDoc: StockInDoc = {
        id: `in-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        docNumber: openDocNum,
        date: today,
        supplier: 'سند افتتاحیه / ثبت اولیه کالا',
        registeredBy: currentUser.fullName || 'مدیر انبار',
        warehouseId: whId,
        entryType: 'StockAdjustment',
        status: 'Confirmed',
        notes: initialStock.notes || `موجودی ابتدای دوره برای کالای جدید ${newItem.name}`,
        items: [{
          itemId: newItem.id,
          quantity: qty,
          unitPrice: newItem.unitPrice || 0,
          notes: 'سند افتتاحیه'
        }],
        createdAt: today
      };
      setStockInDocs(prev => [newDoc, ...prev]);

      const newTrace: TraceabilityEvent = {
        id: `trc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        itemId: newItem.id,
        eventType: 'StockIn',
        quantity: qty,
        targetWarehouseId: whId,
        timestamp: new Date().toISOString(),
        details: `ثبت موجودی اولیه کالای ${newItem.name} در انبار (${qty} ${newItem.unit || 'عدد'})`,
        performedBy: currentUser.fullName || 'سیستم',
        docNumber: openDocNum
      };
      setTraceabilityEvents(prev => [newTrace, ...prev]);
    }
  };

  const updateItem = (id: string, updated: Partial<Item>) => {
    setItems(prev => prev.map(it => it.id === id ? { ...it, ...updated } : it));
    addAudit('ویرایش کالا', 'Item', id, `به‌روزرسانی اطلاعات کالا`);
  };

  const deleteItem = (id: string) => {
    const target = items.find(i => i.id === id);
    setItems(prev => prev.filter(it => it.id !== id));
    addAudit('حذف کالا', 'Item', id, `حذف کالا ${target?.name || id}`);
  };

  const deleteItemsBatch = (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    const idSet = new Set(ids);
    const count = ids.length;
    setItems(prev => prev.filter(it => !idSet.has(it.id)));
    addAudit('حذف دسته‌جمعی کالا', 'Item', `${count} کالا`, `حذف دسته‌جمعی ${count} قلم کالا از سامانه`);
  };

  // Item Group Management
  const addItemGroup = (groupData: Omit<ItemGroup, 'id'>) => {
    const newGroup: ItemGroup = {
      ...groupData,
      id: `cat-${Date.now()}`,
    };
    setItemGroups(prev => [...prev, newGroup]);
    addAudit('تعریف گروه کالای جدید', 'ItemGroup', newGroup.id, `ایجاد گروه ${newGroup.name}`);
  };

  const updateItemGroup = (id: string, updated: Partial<ItemGroup>) => {
    const oldGroup = itemGroups.find(g => g.id === id);
    setItemGroups(prev => prev.map(g => g.id === id ? { ...g, ...updated } : g));
    if (oldGroup && updated.name && updated.name !== oldGroup.name) {
      setItems(prev => prev.map(it => it.group === oldGroup.name ? { ...it, group: updated.name! } : it));
    }
    addAudit('ویرایش گروه کالا', 'ItemGroup', id, `تغییر مشخصات گروه کالا (${updated.name || oldGroup?.name || id})`);
  };

  const deleteItemGroup = (id: string) => {
    const target = itemGroups.find(g => g.id === id);
    setItemGroups(prev => prev.filter(g => g.id !== id));
    if (target) {
      setItems(prev => prev.map(it => it.group === target.name ? { ...it, group: 'عمومی' } : it));
    }
    addAudit('حذف گروه کالا', 'ItemGroup', id, `حذف گروه ${target?.name || id}`);
  };

  const restoreDefaultItemGroups = () => {
    let addedCount = 0;
    setItemGroups(prev => {
      const next = [...prev];
      INITIAL_ITEM_GROUPS.forEach(defGroup => {
        const existingIdx = next.findIndex(g => g.name.trim() === defGroup.name.trim() || g.id === defGroup.id);
        if (existingIdx === -1) {
          next.push({ ...defGroup });
          addedCount++;
        } else {
          const mergedSubs = Array.from(new Set([...(next[existingIdx].subGroups || []), ...(defGroup.subGroups || [])]));
          if (mergedSubs.length !== (next[existingIdx].subGroups || []).length) {
            next[existingIdx] = { ...next[existingIdx], subGroups: mergedSubs };
            addedCount++;
          }
        }
      });
      return next;
    });
    addAudit('بازیابی سرفصل‌های استاندارد کالا', 'ItemGroup', 'DEFAULTS', 'افزودن و تکمیل سرفصل‌های استاندارد الکترونیکی، مکانیکی و صنعتی');
    return {
      addedCount,
      message: addedCount > 0
        ? `${addedCount} سرفصل و زیرگروه استاندارد مکانیکی، صنعتی و الکترونیکی با موفقیت به سامانه اضافه شد.`
        : 'تمامی سرفصل‌های استاندارد مکانیکی و الکترونیکی هم‌اکنون در سامانه موجود هستند.'
    };
  };

  // Warehouse Management
  const addWarehouse = (whData: Omit<Warehouse, 'id'>) => {
    const newWh: Warehouse = {
      ...whData,
      id: `wh-${Date.now()}`,
    };
    setWarehouses(prev => [...prev, newWh]);
    addAudit('تعریف انبار جدید', 'Warehouse', newWh.code, `ایجاد انبار ${newWh.name}`);
  };

  const updateWarehouse = (id: string, updated: Partial<Warehouse>) => {
    setWarehouses(prev => prev.map(w => w.id === id ? { ...w, ...updated } : w));
    addAudit('ویرایش انبار', 'Warehouse', id, 'تغییر مشخصات انبار');
  };

  const deleteWarehouse = (id: string) => {
    const target = warehouses.find(w => w.id === id);
    setWarehouses(prev => prev.filter(w => w.id !== id));
    addAudit('حذف انبار', 'Warehouse', id, `حذف انبار ${target?.name || id}`);
  };

  // Contractor Management
  const addContractor = (contData: Omit<Contractor, 'id'>) => {
    const newCont: Contractor = {
      ...contData,
      id: `cont-${Date.now()}`,
    };
    setContractors(prev => [...prev, newCont]);
    addAudit('تعریف پیمانکار جدید', 'Contractor', newCont.code, `ایجاد پیمانکار ${newCont.name}`);
  };

  const updateContractor = (id: string, updated: Partial<Contractor>) => {
    setContractors(prev => prev.map(c => c.id === id ? { ...c, ...updated } : c));
    addAudit('ویرایش پیمانکار', 'Contractor', id, 'تغییر مشخصات پیمانکار');
  };

  const deleteContractor = (id: string) => {
    const target = contractors.find(c => c.id === id);
    setContractors(prev => prev.filter(c => c.id !== id));
    addAudit('حذف پیمانکار', 'Contractor', id, `حذف پیمانکار ${target?.name || id}`);
  };

  // Contractor Wage Contracts
  const addContractorContract = (contractData: Omit<ContractorWageContract, 'id'>) => {
    const newContract: ContractorWageContract = {
      ...contractData,
      id: `cntr-${Date.now()}`,
    };
    setContractorContracts(prev => [newContract, ...prev]);
    // update contractor active contracts count
    setContractors(prev => prev.map(c => c.id === contractData.contractorId ? { ...c, activeContractsCount: (c.activeContractsCount || 0) + 1 } : c));
    addAudit('ثبت قرارداد کارمزد پیمانکار', 'ContractorWageContract', newContract.contractNumber, `ایجاد قرارداد "${newContract.title}" با نرخ ${newContract.wagePerUnit} ریال`);
  };

  const updateContractorContract = (id: string, updated: Partial<ContractorWageContract>) => {
    setContractorContracts(prev => prev.map(c => c.id === id ? { ...c, ...updated } : c));
    addAudit('ویرایش قرارداد کارمزد', 'ContractorWageContract', id, 'به‌روزرسانی مفاد قرارداد پیمانکار');
  };

  const deleteContractorContract = (id: string) => {
    const target = contractorContracts.find(c => c.id === id);
    setContractorContracts(prev => prev.filter(c => c.id !== id));
    if (target) {
      setContractors(prev => prev.map(c => c.id === target.contractorId ? { ...c, activeContractsCount: Math.max(0, (c.activeContractsCount || 1) - 1) } : c));
    }
    addAudit('حذف قرارداد کارمزد', 'ContractorWageContract', id, `حذف قرارداد ${target?.contractNumber || id}`);
  };

  // Contractor Financial Transactions (Double-Entry Accounting)
  const addContractorTransaction = (txData: Omit<ContractorFinancialTransaction, 'id' | 'createdAt'>) => {
    const newTx: ContractorFinancialTransaction = {
      ...txData,
      id: `ctx-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setContractorTransactions(prev => [newTx, ...prev]);
    
    // Traceability or Notification
    const cont = contractors.find(c => c.id === txData.contractorId);
    const actionDesc = txData.credit > 0 
      ? `ثبت سند کارمزد و بستانکاری به مبلغ ${txData.credit.toLocaleString('fa-IR')} ریال برای ${cont?.name || 'پیمانکار'}`
      : `ثبت سند پرداخت / بدهکاری به مبلغ ${txData.debit.toLocaleString('fa-IR')} ریال برای ${cont?.name || 'پیمانکار'}`;

    addAudit('ثبت سند مالی پیمانکار', 'ContractorFinancialTransaction', newTx.docNumber, actionDesc);
  };

  const updateContractorTransaction = (id: string, updated: Partial<ContractorFinancialTransaction>) => {
    setContractorTransactions(prev => prev.map(t => t.id === id ? { ...t, ...updated } : t));
    addAudit('ویرایش سند مالی پیمانکار', 'ContractorFinancialTransaction', id, 'اصلاح سند حسابداری پیمانکار');
  };

  const deleteContractorTransaction = (id: string) => {
    const target = contractorTransactions.find(t => t.id === id);
    setContractorTransactions(prev => prev.filter(t => t.id !== id));
    addAudit('حذف سند مالی پیمانکار', 'ContractorFinancialTransaction', id, `حذف سند ${target?.docNumber || id}`);
  };

  const getContractorFinancialSummary = (contractorId: string) => {
    const cont = contractors.find(c => c.id === contractorId);
    const txs = contractorTransactions.filter(t => t.contractorId === contractorId);
    const contracts = contractorContracts.filter(c => c.contractorId === contractorId);

    const initialBal = cont?.initialBalance || 0; // positive = credit (we owe him), negative = debit (he owes us)
    let totalDebit = initialBal < 0 ? Math.abs(initialBal) : 0;
    let totalCredit = initialBal > 0 ? initialBal : 0;
    let totalProducedQuantity = 0;

    txs.forEach(t => {
      totalDebit += t.debit || 0;
      totalCredit += t.credit || 0;
      if (t.productionQuantity) {
        totalProducedQuantity += t.productionQuantity;
      }
    });

    const balance = totalCredit - totalDebit; // > 0: Creditor (طلبکار / مانده بستانکار), < 0: Debtor (بدهکار), 0: Settled (تسویه)
    let status: 'Creditor' | 'Debtor' | 'Settled' = 'Settled';
    if (balance > 0) status = 'Creditor';
    else if (balance < 0) status = 'Debtor';

    return {
      totalDebit,
      totalCredit,
      balance: Math.abs(balance),
      status,
      totalProducedQuantity,
      activeContractsCount: contracts.filter(c => c.status === 'Active').length,
      transactionsCount: txs.length,
    };
  };

  // BOM Management (Full CRUD & Component Level Editing / Deletion)
  const addBOM = (bomData: Omit<BOM, 'id' | 'createdAt'>) => {
    const newBom: BOM = {
      ...bomData,
      id: `bom-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setBoms(prev => {
      const updated = [newBom, ...prev];
      pushStateToServer({ boms: updated });
      return updated;
    });
    addAudit('تعریف فرمول ساخت (BOM)', 'BOM', newBom.id, `ایجاد فرمول ساخت ${newBom.name}`);
  };

  const updateBOM = (id: string, updatedFields: Partial<BOM>) => {
    setBoms(prev => {
      const updated = prev.map(b => b.id === id ? { ...b, ...updatedFields } : b);
      pushStateToServer({ boms: updated });
      return updated;
    });
    addAudit('ویرایش فرمول ساخت', 'BOM', id, 'تغییر مشخصات یا اقلام فرمول ساخت');
  };

  const deleteBOM = (id: string) => {
    const target = boms.find(b => b.id === id);
    setBoms(prev => {
      const updated = prev.filter(b => b.id !== id);
      pushStateToServer({ boms: updated });
      return updated;
    });
    addAudit('حذف فرمول ساخت', 'BOM', id, `حذف فرمول ${target?.name || id}`);
  };

  const deleteBOMComponentItem = (bomId: string, itemIndex: number) => {
    setBoms(prev => {
      const updated = prev.map(b => {
        if (b.id !== bomId) return b;
        const newItems = b.items.filter((_, idx) => idx !== itemIndex);
        return { ...b, items: newItems };
      });
      pushStateToServer({ boms: updated });
      return updated;
    });
    addAudit('حذف قطعه از فرمول BOM', 'BOM', bomId, `حذف ردیف ${itemIndex + 1} از قطعات فرمول`);
  };

  const addBOMComponentItem = (
    bomId: string, 
    newItem: { itemId: string; quantityNeeded: number; unit?: string; scrapAllowancePercent?: number; notes?: string }
  ) => {
    setBoms(prev => {
      const updated = prev.map(b => {
        if (b.id !== bomId) return b;
        const itemObj = items.find(i => i.id === newItem.itemId);
        const newItems = [
          ...b.items,
          {
            itemId: newItem.itemId,
            quantityNeeded: Number(newItem.quantityNeeded) || 1,
            unit: newItem.unit || itemObj?.unit || 'عدد',
            scrapAllowancePercent: Number(newItem.scrapAllowancePercent) || 0,
            notes: newItem.notes || '',
          }
        ];
        return { ...b, items: newItems };
      });
      pushStateToServer({ boms: updated });
      return updated;
    });
    addAudit('افزودن قطعه به فرمول BOM', 'BOM', bomId, `افزودن قطعه جدید به فرمول ساخت`);
  };

  const updateBOMComponentItem = (
    bomId: string, 
    itemIndex: number, 
    updatedFields: { quantityNeeded?: number; scrapAllowancePercent?: number; unit?: string; notes?: string }
  ) => {
    setBoms(prev => {
      const updated = prev.map(b => {
        if (b.id !== bomId) return b;
        const newItems = b.items.map((it, idx) => {
          if (idx !== itemIndex) return it;
          return {
            ...it,
            ...updatedFields,
            quantityNeeded: updatedFields.quantityNeeded !== undefined ? Number(updatedFields.quantityNeeded) : it.quantityNeeded,
            scrapAllowancePercent: updatedFields.scrapAllowancePercent !== undefined ? Number(updatedFields.scrapAllowancePercent) : it.scrapAllowancePercent,
          };
        });
        return { ...b, items: newItems };
      });
      pushStateToServer({ boms: updated });
      return updated;
    });
    addAudit('ویرایش قطعه در فرمول BOM', 'BOM', bomId, `ویرایش مشخصات ردیف ${itemIndex + 1} از فرمول`);
  };

  // =========================================================================
  // EXCEL BATCH IMPORT & SMART CASCADE PRODUCTION CALCULATIONS
  // =========================================================================

  // 1. Batch Import Items from Excel
  const importItemsBatch = (
    newItemsList: Omit<Item, 'id' | 'createdAt'>[], 
    groupsToCreate?: { name: string; subGroup: string }[]
  ): { count: number; updatedCount: number } => {
    const dateStr = new Date().toISOString().substring(0, 10);
    let addedCount = 0;
    let updatedCount = 0;

    // Create any missing groups automatically
    if (groupsToCreate && groupsToCreate.length > 0) {
      setItemGroups(prev => {
        const nextGroups = [...prev];
        groupsToCreate.forEach(g => {
          const existing = nextGroups.find(x => x.name.trim().toLowerCase() === g.name.trim().toLowerCase());
          if (!existing) {
            nextGroups.push({
              id: `cat-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              name: g.name,
              code: `GRP-${Math.floor(10 + Math.random() * 90)}`,
              description: 'ایجاد خودکار از اکسل کالاها',
              subGroups: g.subGroup ? [g.subGroup] : ['عمومی']
            });
          } else if (g.subGroup && !existing.subGroups?.includes(g.subGroup)) {
            existing.subGroups = [...(existing.subGroups || []), g.subGroup];
          }
        });
        return nextGroups;
      });
    }

    setItems(prevItems => {
      const itemsMap = new Map<string, Item>();
      prevItems.forEach(it => itemsMap.set(it.code.toLowerCase().trim(), it));

      newItemsList.forEach(rawItem => {
        const rawWithOld = rawItem as any;
        const oldCodeKey = rawWithOld.oldCode ? String(rawWithOld.oldCode).toLowerCase().trim() : '';
        const oldNameKey = rawWithOld.oldName ? String(rawWithOld.oldName).toLowerCase().trim() : '';
        const currentCodeKey = rawItem.code ? String(rawItem.code).toLowerCase().trim() : '';
        const currentNameKey = rawItem.name ? String(rawItem.name).toLowerCase().trim() : '';

        let existingItem: Item | undefined = undefined;
        let matchedMapKey: string | undefined = undefined;

        if (oldCodeKey) {
          for (const [mapKey, itemObj] of itemsMap.entries()) {
            if (itemObj.code.toLowerCase().trim() === oldCodeKey) {
              existingItem = itemObj;
              matchedMapKey = mapKey;
              break;
            }
          }
        }

        if (!existingItem && oldNameKey) {
          for (const [mapKey, itemObj] of itemsMap.entries()) {
            if (itemObj.name.toLowerCase().trim() === oldNameKey) {
              existingItem = itemObj;
              matchedMapKey = mapKey;
              break;
            }
          }
        }

        if (!existingItem && currentCodeKey) {
          for (const [mapKey, itemObj] of itemsMap.entries()) {
            if (itemObj.code.toLowerCase().trim() === currentCodeKey) {
              existingItem = itemObj;
              matchedMapKey = mapKey;
              break;
            }
          }
        }

        if (!existingItem && currentNameKey) {
          for (const [mapKey, itemObj] of itemsMap.entries()) {
            if (itemObj.name.toLowerCase().trim() === currentNameKey) {
              existingItem = itemObj;
              matchedMapKey = mapKey;
              break;
            }
          }
        }

        if (existingItem && matchedMapKey) {
          // Update existing item (replacing code/name/price/description in place)
          itemsMap.delete(matchedMapKey);
          const cleanItemProps = { ...rawItem };
          delete (cleanItemProps as any).oldCode;
          delete (cleanItemProps as any).oldName;

          const updatedItem: Item = {
            ...existingItem,
            ...cleanItemProps,
            id: existingItem.id,
            createdAt: existingItem.createdAt
          };
          itemsMap.set(updatedItem.code.toLowerCase().trim(), updatedItem);
          updatedCount++;
        } else {
          // Create new item
          const cleanItemProps = { ...rawItem };
          delete (cleanItemProps as any).oldCode;
          delete (cleanItemProps as any).oldName;

          const newItem: Item = {
            ...cleanItemProps,
            id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            createdAt: dateStr,
          };
          itemsMap.set(newItem.code.toLowerCase().trim(), newItem);
          addedCount++;
        }
      });

      return Array.from(itemsMap.values());
    });

    addAudit(
      'ورود دسته‌ای کالاها از اکسل', 
      'Item', 
      'EXCEL_IMPORT', 
      `افزودن ${addedCount} کالای جدید و به‌روزرسانی ${updatedCount} کالا از طریق فایل اکسل`
    );

    return { count: addedCount, updatedCount };
  };

  // 2. Batch Import Initial Stock (موجودی ابتدای دوره) from Excel
  const importInitialStockBatch = (rows: InitialStockParsedRow[]): { count: number; docNumber: string } => {
    const today = new Date().toISOString().substring(0, 10);
    const docNumber = `OPN-${new Date().getFullYear()}${(new Date().getMonth() + 1).toString().padStart(2, '0')}-${Math.floor(100 + Math.random() * 900)}`;

    // Group rows by warehouse to create clean opening StockIn documents
    const rowsByWarehouse = new Map<string, InitialStockParsedRow[]>();
    rows.forEach(r => {
      if (!rowsByWarehouse.has(r.warehouseId)) {
        rowsByWarehouse.set(r.warehouseId, []);
      }
      rowsByWarehouse.get(r.warehouseId)!.push(r);
    });

    // Update inventory balance table
    setInventory(prevInv => {
      const invMap = new Map<string, InventoryBalance>();
      prevInv.forEach(inv => {
        invMap.set(`${inv.warehouseId}_${inv.itemId}`, { ...inv });
      });

      rows.forEach(r => {
        const key = `${r.warehouseId}_${r.itemId}`;
        invMap.set(key, {
          warehouseId: r.warehouseId,
          itemId: r.itemId,
          quantity: r.quantity, // Set to opening balance
          reservedQuantity: 0,
          lastUpdated: today
        });
      });

      return Array.from(invMap.values());
    });

    // Create StockInDoc for each warehouse opening
    const newDocs: StockInDoc[] = [];
    const newTraces: TraceabilityEvent[] = [];

    rowsByWarehouse.forEach((whRows, whId) => {
      const whDocNum = `${docNumber}-${whId.substring(0, 5)}`;
      const newDoc: StockInDoc = {
        id: `in-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        docNumber: whDocNum,
        date: today,
        supplier: 'سند افتتاحیه / موجودی ابتدای دوره',
        registeredBy: currentUser.fullName || 'مدیر انبار',
        warehouseId: whId,
        entryType: 'StockAdjustment',
        status: 'Confirmed',
        notes: 'ثبت خودکار موجودی ابتدای دوره از طریق فایل اکسل',
        items: whRows.map(r => ({
          itemId: r.itemId,
          quantity: r.quantity,
          unitPrice: r.unitPrice,
          notes: r.notes || 'سند افتتاحیه'
        })),
        createdAt: today
      };
      newDocs.push(newDoc);

      whRows.forEach(r => {
        newTraces.push({
          id: `trc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          itemId: r.itemId,
          timestamp: `${today} 08:00:00`,
          eventType: 'StockIn',
          targetWarehouseId: r.warehouseId,
          docNumber: whDocNum,
          quantity: r.quantity,
          details: `سند افتتاحیه و موجودی اول دوره (${r.quantity} ${r.itemName || ''})`,
          performedBy: currentUser.fullName || 'مدیر سیستم'
        });
      });
    });

    setStockInDocs(prev => [...newDocs, ...prev]);
    setTraceabilityEvents(prev => [...newTraces, ...prev]);

    addAudit(
      'ثبت موجودی ابتدای دوره از اکسل', 
      'StockInDoc', 
      docNumber, 
      `ثبت و تنظیم موجودی افتتاحیه برای ${rows.length} قلم کالا در ${rowsByWarehouse.size} انبار`
    );

    return { count: rows.length, docNumber };
  };

  // 3. Batch Import BOMs from Excel
  const importBOMsBatch = (newBomsList: Omit<BOM, 'id' | 'createdAt'>[]): { count: number } => {
    const today = new Date().toISOString().substring(0, 10);
    let addedCount = 0;

    setBoms(prevBoms => {
      const bomsMap = new Map<string, BOM>();
      prevBoms.forEach(b => {
        const key = `${b.finishedItemId}_${b.name.trim().toLowerCase()}_${b.version.trim().toLowerCase()}`;
        bomsMap.set(key, b);
      });

      newBomsList.forEach(rawBom => {
        const key = `${rawBom.finishedItemId}_${rawBom.name.trim().toLowerCase()}_${rawBom.version.trim().toLowerCase()}`;
        const existing = bomsMap.get(key);
        if (existing) {
          // Update items
          bomsMap.set(key, {
            ...existing,
            ...rawBom,
          });
        } else {
          const newBom: BOM = {
            ...rawBom,
            id: `bom-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            createdAt: today
          };
          bomsMap.set(key, newBom);
          addedCount++;
        }
      });

      return Array.from(bomsMap.values());
    });

    addAudit(
      'ورود فرمول‌های ساخت از اکسل', 
      'BOM', 
      'EXCEL_IMPORT', 
      `ثبت و به‌روزرسانی ${newBomsList.length} فرمول ساخت (BOM) از طریق فایل اکسل`
    );

    return { count: newBomsList.length };
  };

  // 4. Multi-Level Stage Scaling Engine (محاسبه هوشمند اهداف مراحل تولید)
  const applySmartStageTargetsToProject = (
    projectId: string,
    customOverrides?: { projectScrap?: number; stepScraps?: Record<string, number> }
  ): { success: boolean; message: string; count: number } => {
    const targetProject = projects.find(p => p.id === projectId);
    if (!targetProject) {
      return { success: false, message: 'پروژه مورد نظر یافت نشد.', count: 0 };
    }

    const { calculations } = calculateAllProjectStageTargets(targetProject, boms, items, customOverrides);
    const targetMap = new Map<string, number>();
    const scrapMap = new Map<string, number>();
    calculations.forEach(c => {
      targetMap.set(c.stepId, c.calculatedSmartTargetQty);
      if (c.scrapPercent !== undefined) {
        scrapMap.set(c.stepId, c.scrapPercent);
      }
    });

    const updatedSteps = applySmartTargetsToProjectSteps(targetProject.steps, targetMap, scrapMap);

    setProjects(prev => {
      const updated = prev.map(p => {
        if (p.id !== projectId) return p;
        return {
          ...p,
          scrapAllowancePercent: customOverrides?.projectScrap !== undefined ? customOverrides.projectScrap : p.scrapAllowancePercent,
          steps: updatedSteps
        };
      });
      pushStateToServer({ projects: updated });
      return updated;
    });

    addAudit(
      'محاسبه هوشمند اهداف مراحل تولید',
      'Project',
      targetProject.code,
      `محاسبه خودکار اهداف ${calculations.length} مرحله بر اساس فرمول ساخت BOM و ضریب ضایعات (تیراژ نهایی: ${targetProject.targetQuantity})`
    );

    return {
      success: true,
      message: `اهداف ${calculations.length} مرحله از پروژه بر اساس درخت BOM و ضریب ضایعات با موفقیت به‌روزرسانی شد.`,
      count: calculations.length
    };
  };

  // Project Management (Full CRUD & Instant Duplication Engine)
  const addProject = (projData: Omit<Project, 'id'>) => {
    const newProj: Project = {
      ...projData,
      id: `proj-${Date.now()}`,
    };
    setProjects(prev => {
      const updated = [newProj, ...prev];
      pushStateToServer({ projects: updated });
      return updated;
    });
    addAudit('ایجاد پروژه جدید', 'Project', newProj.code, `تعریف پروژه ${newProj.name}`);
  };

  const updateProject = (id: string, updatedFields: Partial<Project>) => {
    setProjects(prev => {
      const updated = prev.map(p => p.id === id ? { ...p, ...updatedFields } : p);
      pushStateToServer({ projects: updated });
      return updated;
    });
    addAudit('ویرایش پروژه', 'Project', id, 'به‌روزرسانی مشخصات پروژه');
  };

  const deleteProject = (id: string) => {
    const target = projects.find(p => p.id === id);
    setProjects(prev => {
      const updated = prev.filter(p => p.id !== id);
      pushStateToServer({ projects: updated });
      return updated;
    });
    addAudit('حذف پروژه', 'Project', id, `حذف پروژه ${target?.name || id}`);
  };

  const duplicateProject = (
    projectId: string, 
    customOptions?: { name?: string; code?: string; client?: string; targetQuantity?: number; copySteps?: boolean }
  ): Project => {
    const sourceProj = projects.find(p => p.id === projectId);
    if (!sourceProj) {
      throw new Error('پروژه مورد نظر جهت کپی یافت نشد.');
    }

    let newCode = customOptions?.code?.trim() || `${sourceProj.code}-کپی`;
    if (projects.some(p => p.code === newCode)) {
      let suffix = 2;
      while (projects.some(p => p.code === `${newCode}-${suffix}`)) {
        suffix += 1;
      }
      newCode = `${newCode}-${suffix}`;
    }
    const newName = customOptions?.name?.trim() || `${sourceProj.name} (نسخه کپی)`;
    const newClient = customOptions?.client?.trim() || sourceProj.client;
    const newTargetQuantity = customOptions?.targetQuantity !== undefined && customOptions.targetQuantity > 0
      ? customOptions.targetQuantity
      : sourceProj.targetQuantity;

    // Helper to recursively deep-clone steps with fresh unique IDs and reset progress/handover data
    const cloneStepRecursive = (step: ProjectStep, parentIdxStr: string): ProjectStep => {
      const newStepId = makeUid('step');
      const clonedSubSteps = step.subSteps && step.subSteps.length > 0
        ? step.subSteps.map((ss, sIdx) => cloneStepRecursive(ss, `${parentIdxStr}.${sIdx + 1}`))
        : [];
      const clonedChildren = step.children && step.children.length > 0
        ? step.children.map((ch, cIdx) => cloneStepRecursive(ch, `${parentIdxStr}.${cIdx + 1}`))
        : undefined;
      return {
        ...step,
        id: newStepId,
        status: 'Pending',
        progressPercent: 0,
        completedQuantity: 0,
        scrapQuantity: 0,
        completedDate: undefined,
        lastHandoverDate: undefined,
        lastHandoverDocNumber: undefined,
        lastHandoverOperator: undefined,
        outputQuantity: step.outputQuantity || step.targetQuantity || newTargetQuantity,
        targetQuantity: step.targetQuantity || step.outputQuantity || newTargetQuantity,
        bomItems: step.bomItems ? step.bomItems.map(bi => ({ ...bi })) : [],
        subSteps: clonedSubSteps,
        ...(clonedChildren ? { children: clonedChildren } : {}),
      };
    };

    const clonedSteps = (customOptions?.copySteps !== false && sourceProj.steps)
      ? sourceProj.steps.map((s, idx) => cloneStepRecursive(s, String(idx + 1)))
      : [];

    const newProj: Project = {
      ...sourceProj,
      id: makeUid('proj'),
      code: newCode,
      name: newName,
      client: newClient,
      targetQuantity: newTargetQuantity,
      producedQuantity: 0,
      status: 'Planning',
      progressPercent: 0,
      startDate: new Date().toLocaleDateString('fa-IR'),
      steps: clonedSteps,
      description: sourceProj.description 
        ? `کپی‌شده از پروژه ${sourceProj.name} (${sourceProj.code}). ${sourceProj.description}` 
        : `کپی‌شده از پروژه ${sourceProj.name} (${sourceProj.code})`,
    };

    setProjects(prev => {
      const updated = [newProj, ...prev];
      pushStateToServer({ projects: updated });
      return updated;
    });

    addAudit('کپی و تکثیر پروژه', 'Project', newProj.code, `ایجاد نسخه کپی از پروژه "${sourceProj.name}" با کد جدید "${newProj.code}"`);
    return newProj;
  };

  const computeAvgProjectProgress = (steps: ProjectStep[], fallbackTargetQty: number): { avgProgress: number; isAllDone: boolean } => {
    if (!steps || steps.length === 0) return { avgProgress: 0, isAllDone: false };
    const normalized = rollupStepHierarchy(steps, fallbackTargetQty, new Date().toLocaleDateString('fa-IR'));
    const topProgresses = normalized.map(s => (s.status === 'Completed' ? 100 : (s.progressPercent || 0)));
    const avgProgress = Math.round(topProgresses.reduce((a, b) => a + b, 0) / topProgresses.length);
    return { avgProgress, isAllDone: topProgresses.every(v => v >= 100) };
  };

  const updateProjectStepDetails = (projectId: string, stepId: string, updated: Partial<ProjectStep>) => {
    const updateStepRec = (steps: ProjectStep[]): ProjectStep[] => {
      return steps.map(s => {
        if (s.id === stepId) {
          return { ...s, ...updated };
        }
        const next: ProjectStep = { ...s };
        if (s.subSteps && s.subSteps.length > 0) {
          next.subSteps = updateStepRec(s.subSteps);
        }
        if (s.children && s.children.length > 0) {
          next.children = updateStepRec(s.children);
        }
        return next;
      });
    };

    setProjects(prev => {
      const nextProjects = prev.map(p => {
        if (p.id !== projectId) return p;
        const nextSteps = updateStepRec(p.steps);
        const { avgProgress, isAllDone } = computeAvgProjectProgress(nextSteps, p.targetQuantity || 1);
        const nextStatus = isAllDone ? 'Completed' : (p.status === 'Completed' && !isAllDone ? 'Active' : p.status);
        return { ...p, steps: nextSteps, progressPercent: avgProgress, status: nextStatus };
      });
      pushStateToServer({ projects: nextProjects });
      return nextProjects;
    });
    addAudit('ویرایش جزئیات مرحله پروژه', 'ProjectStep', stepId, 'تغییر مشخصات مرحله');
  };

  const deleteProjectStep = (projectId: string, stepId: string) => {
    const deleteStepRec = (steps: ProjectStep[]): ProjectStep[] => {
      return steps
        .filter(s => s.id !== stepId)
        .map(s => {
          const next: ProjectStep = { ...s };
          if (s.subSteps && s.subSteps.length > 0) {
            next.subSteps = deleteStepRec(s.subSteps);
          }
          if (s.children && s.children.length > 0) {
            next.children = deleteStepRec(s.children);
          }
          return next;
        });
    };

    setProjects(prev => {
      const nextProjects = prev.map(p => {
        if (p.id !== projectId) return p;
        const nextSteps = deleteStepRec(p.steps);
        const { avgProgress, isAllDone } = computeAvgProjectProgress(nextSteps, p.targetQuantity || 1);
        const nextStatus = isAllDone ? 'Completed' : (p.status === 'Completed' && !isAllDone ? 'Active' : p.status);
        return { ...p, steps: nextSteps, progressPercent: avgProgress, status: nextStatus };
      });
      pushStateToServer({ projects: nextProjects });
      return nextProjects;
    });
    addAudit('حذف مرحله پروژه', 'ProjectStep', stepId, 'حذف مرحله از پروژه');
  };

  // Calculate complete project progress summary
  const calculateProjectProgressSummary = (project: Project) => {
    let totalSteps = 0;
    let completedSteps = 0;
    let inProgressSteps = 0;
    let pendingSteps = 0;
    let progressSum = 0;
    const stepsSummary: {
      stepId: string;
      stepName: string;
      targetQuantity: number;
      completedQuantity: number;
      scrapQuantity: number;
      progressPercent: number;
      status: 'Pending' | 'InProgress' | 'Completed';
    }[] = [];

    const analyzeStepsRec = (steps: ProjectStep[]) => {
      steps.forEach(s => {
        totalSteps += 1;
        const stepTarget = s.outputQuantity || s.targetQuantity || project.targetQuantity || 1;
        const stepCompleted = s.completedQuantity || (s.status === 'Completed' ? stepTarget : 0);
        const stepScrap = s.scrapQuantity || 0;
        let stepProgress = s.status === 'Completed' ? 100 : (s.progressPercent !== undefined ? s.progressPercent : Math.min(100, Math.round((stepCompleted / stepTarget) * 100)));
        if (s.status === 'InProgress' && stepProgress === 0) stepProgress = 15; // In progress initial estimate

        if (s.status === 'Completed') completedSteps += 1;
        else if (s.status === 'InProgress') inProgressSteps += 1;
        else pendingSteps += 1;

        progressSum += stepProgress;
        stepsSummary.push({
          stepId: s.id,
          stepName: s.name || s.title || `مرحله ${s.stepNumber}`,
          targetQuantity: stepTarget,
          completedQuantity: stepCompleted,
          scrapQuantity: stepScrap,
          progressPercent: stepProgress,
          status: s.status,
        });

        if (s.subSteps && s.subSteps.length > 0) {
          analyzeStepsRec(s.subSteps);
        }
      });
    };

    if (project.steps && project.steps.length > 0) {
      analyzeStepsRec(project.steps);
    }

    const averageProgressPercent = totalSteps > 0 ? Math.round(progressSum / totalSteps) : (project.progressPercent || 0);

    return {
      totalSteps,
      completedSteps,
      inProgressSteps,
      pendingSteps,
      averageProgressPercent,
      stepsSummary,
    };
  };

  const updateProjectStep = (projectId: string, stepId: string, status: 'Pending' | 'InProgress' | 'Completed') => {
    const today = new Date().toLocaleDateString('fa-IR');
    const targetProj = projects.find(p => p.id === projectId);
    let becameCompleted = false;

    setProjects(prev => {
      const nextProjects = prev.map(p => {
        if (p.id !== projectId) return p;

        const updateStepStatusRecursively = (steps: ProjectStep[]): ProjectStep[] => {
          return steps.map(s => {
            if (s.id === stepId) {
              const stepTarget = s.outputQuantity || s.targetQuantity || p.targetQuantity || 1;
              const newCompleted = status === 'Completed'
                ? (s.completedQuantity && s.completedQuantity > 0 ? s.completedQuantity : stepTarget)
                : (status === 'Pending' ? 0 : (s.completedQuantity || 0));
              const calcProgress = status === 'Completed'
                ? 100
                : (status === 'Pending'
                  ? 0
                  : (s.progressPercent !== undefined && s.progressPercent > 0 && s.progressPercent < 100
                    ? s.progressPercent
                    : 25));
              return {
                ...s,
                status,
                completedQuantity: newCompleted,
                progressPercent: calcProgress,
                completedDate: status === 'Completed' ? (s.completedDate || today) : undefined,
              };
            }
            if (s.subSteps && s.subSteps.length > 0) {
              const newSubs = updateStepStatusRecursively(s.subSteps);
              const allSubsDone = newSubs.every(sub => sub.status === 'Completed' || (sub.progressPercent || 0) >= 100);
              const avgSubPrg = Math.round(newSubs.reduce((acc, sub) => acc + (sub.progressPercent || 0), 0) / newSubs.length);
              return {
                ...s,
                subSteps: newSubs,
                progressPercent: allSubsDone ? 100 : avgSubPrg,
                status: allSubsDone ? 'Completed' : (avgSubPrg > 0 ? 'InProgress' : 'Pending'),
                completedDate: allSubsDone ? (s.completedDate || today) : undefined,
              };
            }
            if (s.children && s.children.length > 0) {
              const newChildren = updateStepStatusRecursively(s.children);
              const allChildDone = newChildren.every(sub => sub.status === 'Completed' || (sub.progressPercent || 0) >= 100);
              const avgChildPrg = Math.round(newChildren.reduce((acc, sub) => acc + (sub.progressPercent || 0), 0) / newChildren.length);
              return {
                ...s,
                children: newChildren,
                progressPercent: allChildDone ? 100 : avgChildPrg,
                status: allChildDone ? 'Completed' : (avgChildPrg > 0 ? 'InProgress' : 'Pending'),
                completedDate: allChildDone ? (s.completedDate || today) : undefined,
              };
            }
            return s;
          });
        };

        const updatedSteps = updateStepStatusRecursively(p.steps);
        const { avgProgress, isAllDone } = computeAvgProjectProgress(updatedSteps, p.targetQuantity || 1);
        const newProjStatus = isAllDone
          ? 'Completed'
          : (avgProgress > 0 && (p.status === 'Planning' || p.status === 'Completed') ? 'Active' : p.status);
        if (isAllDone && p.status !== 'Completed') {
          becameCompleted = true;
        }

        return {
          ...p,
          steps: updatedSteps,
          progressPercent: avgProgress,
          status: newProjStatus,
        };
      });
      pushStateToServer({ projects: nextProjects });
      return nextProjects;
    });

    if (becameCompleted && targetProj) {
      sendSystemNotification({
        type: 'ProjectFinished',
        title: 'تکمیل کامل پروژه تولید',
        message: `تمامی مراحل پروژه «${targetProj.name}» (${targetProj.code}) تکمیل و پیشرفت به ۱۰۰٪ رسید.`,
        linkTab: 'projects',
        priority: 'normal',
        senderName: currentUser.fullName
      });
    }

    addAudit('تغییر وضعیت مرحله پروژه', 'ProjectStep', stepId, `تغییر وضعیت مرحله به ${status}`);
  };

  const deleteMaterialHandover = (id: string) => {
    setMaterialHandovers(prev => prev.filter(h => h.id !== id));
    addAudit('حذف برگه تحویل قطعات', 'MaterialHandover', id, 'حذف برگه تحویل قطعات');
  };

  // Direct Handover of Stage Materials to Operator with Automatic Stage Transition (Or 2-step via Cartable)
  const handoverStepMaterials = (data: {
    projectId: string;
    stepId: string;
    operatorId: string;
    operatorName: string;
    supervisorName?: string;
    sourceWarehouseId: string;
    items: { itemId: string; quantity: number; notes?: string }[];
    salonName?: string;
    machineCode?: string;
    notes?: string;
  }) => {
    const today = new Date().toLocaleDateString('fa-IR');
    const time = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const activeFiscalYear = fiscalYears.find(f => f.status === 'Active');
    const yearCode = activeFiscalYear?.yearCode || '1404';
    const docSeq = String(Date.now()).slice(-4) + Math.floor(10 + Math.random() * 89);
    const docNumber = `HND-${yearCode}-${docSeq}`;

    if (!data.items || data.items.length === 0) {
      return { success: false, message: 'هیچ قلم کالایی برای تحویل انتخاب نشده است.', docNumber: '' };
    }
    const validItems = data.items.filter(it => it.itemId && Number(it.quantity) > 0);
    if (validItems.length === 0) {
      return { success: false, message: 'تعداد اقلام تحویلی باید بزرگ‌تر از صفر باشد.', docNumber: '' };
    }

    const srcWh = warehouses.find(w => w.id === data.sourceWarehouseId);
    if (!srcWh) {
      return { success: false, message: 'انبار مبدا معتبر یافت نشد.', docNumber: '' };
    }

    const isCentralWarehouse = srcWh.warehouseType === 'Central';

    if (isCentralWarehouse) {
      // 1. Create a 2-step verification cartable transfer routed to Central Warehouse
      const proj = projects.find(p => p.id === data.projectId);
      const targetWh =
        warehouses.find(w => w.linkedProjectId === data.projectId && w.id !== data.sourceWarehouseId) ||
        warehouses.find(w => w.warehouseType === 'Production' && w.id !== data.sourceWarehouseId) ||
        warehouses.find(w => w.id !== data.sourceWarehouseId) ||
        srcWh;

      if (targetWh.id === srcWh.id) {
        return {
          success: false,
          message: 'انبار مقصد مجزایی برای ارسال درخواست از انبار مرکزی تعریف نشده است.',
          docNumber: ''
        };
      }

      createTransfer({
        sourceWarehouseId: data.sourceWarehouseId,
        targetWarehouseId: targetWh.id,
        projectId: data.projectId,
        stepId: data.stepId,
        projectName: proj?.name || proj?.title || proj?.code,
        requestedBy: data.supervisorName || currentUser.fullName,
        requestDate: today,
        handlerName: data.operatorName,
        items: validItems.map(it => ({
          itemId: resolveItemId(it.itemId),
          quantity: Number(it.quantity),
          notes: it.notes
        })),
        notes: `درخواست تحویل مواد مرحله به اپراتور ${data.operatorName} (نیاز به تایید دو مرحله‌ای) | ${data.notes || ''}`,
        docNumber: docNumber,
        status: 'Pending',
        date: today
      });
      return {
        success: true,
        message: `درخواست تحویل قطعات با موفقیت ثبت شد و جهت بررسی و صدور حواله به کارتابل انبار مرکزی ارسال گردید (مقصد: ${targetWh.name}).`,
        docNumber
      };
    }

    // Stock shortage validation before direct handover deduction
    const shortages: string[] = [];
    validItems.forEach(it => {
      const canonicalId = resolveItemId(it.itemId);
      const avail = getItemQuantityInWarehouse(canonicalId, data.sourceWarehouseId);
      if (avail < Number(it.quantity)) {
        const itemObj = items.find(i => i.id === canonicalId || i.code === it.itemId);
        shortages.push(`${itemObj?.name || it.itemId} (نیاز: ${it.quantity}، موجود: ${avail})`);
      }
    });
    if (shortages.length > 0) {
      return {
        success: false,
        message: `موجودی انبار مبدا (${srcWh.name}) کافی نیست: ${shortages.join('، ')}`,
        docNumber: ''
      };
    }

    // 1. Deduct stock from source warehouse and log traceability with ISO timestamp
    const traces: TraceabilityEvent[] = [];
    validItems.forEach(it => {
      const canonicalId = resolveItemId(it.itemId);
      const qty = Number(it.quantity);
      adjustStock(canonicalId, data.sourceWarehouseId, -qty);

      const itemObj = items.find(i => i.id === canonicalId);
      traces.push({
        id: makeUid('trc'),
        itemId: canonicalId,
        timestamp: nowTs,
        eventType: 'ProjectConsumption',
        sourceWarehouseId: data.sourceWarehouseId,
        projectId: data.projectId,
        operatorName: data.operatorName,
        quantity: qty,
        docNumber: docNumber,
        details: `تحویل مستقیم مواد اولیه/قطعات به اپراتور (${qty} ${itemObj?.unit || 'عدد'}) جهت شروع مرحله`,
        performedBy: data.supervisorName || currentUser.fullName,
      });
    });
    if (traces.length > 0) {
      setTraceabilityEvents(t => [...traces, ...t]);
    }

    const itemsFormatted = validItems.map(it => {
      const canonicalId = resolveItemId(it.itemId);
      const itemObj = items.find(i => i.id === canonicalId);
      return {
        itemId: canonicalId,
        itemCode: itemObj?.code || '',
        itemName: itemObj?.name || 'قطعه',
        unit: itemObj?.unit || 'عدد',
        quantity: Number(it.quantity),
        notes: it.notes
      };
    });

    // 2. Save Material Handover Record
    const newHandover: MaterialHandover = {
      id: makeUid('hnd'),
      docNumber,
      shiftSupervisor: data.supervisorName || currentUser.fullName,
      salonName: data.salonName || 'سالن مونتاژ و تولید',
      operatorId: data.operatorId,
      operatorName: data.operatorName,
      projectId: data.projectId,
      stepId: data.stepId,
      machineCode: data.machineCode || 'LINE-01',
      date: today,
      startTime: time,
      sourceWarehouseId: data.sourceWarehouseId,
      items: itemsFormatted,
      notes: data.notes,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setMaterialHandovers(prev => [newHandover, ...prev]);

    // 3. Automatically transition stage status to InProgress & project to Active + recalculate progress
    setProjects(prev => {
      const nextProjects = prev.map(p => {
        if (p.id !== data.projectId) return p;

        const updateStepRec = (steps: ProjectStep[]): ProjectStep[] => {
          return steps.map(s => {
            if (s.id === data.stepId) {
              return {
                ...s,
                status: s.status === 'Completed' ? 'Completed' : 'InProgress',
                lastHandoverDate: today,
                lastHandoverOperator: data.operatorName,
                lastHandoverDocNumber: docNumber,
                progressPercent: s.progressPercent && s.progressPercent > 0 ? s.progressPercent : 15,
              };
            }
            const next: ProjectStep = { ...s };
            if (s.subSteps && s.subSteps.length > 0) {
              next.subSteps = updateStepRec(s.subSteps);
            }
            if (s.children && s.children.length > 0) {
              next.children = updateStepRec(s.children);
            }
            return next;
          });
        };

        const updatedSteps = rollupStepHierarchy(updateStepRec(p.steps), p.targetQuantity || 1, today);
        const { avgProgress } = computeAvgProjectProgress(updatedSteps, p.targetQuantity || 1);
        return {
          ...p,
          steps: updatedSteps,
          progressPercent: avgProgress,
          status: p.status === 'Planning' ? 'Active' : p.status,
        };
      });
      pushStateToServer({ projects: nextProjects });
      return nextProjects;
    });

    addAudit('تحویل قطعات و شروع مرحله پروژه', 'ProjectStep', data.stepId, `تحویل قطعات مرحله به اپراتور ${data.operatorName} (سند ${docNumber})`);

    return {
      success: true,
      message: `قطعات با موفقیت از انبار کسر و به اپراتور تحویل داده شد. وضعیت مرحله به «در حال انجام» تغییر یافت.`,
      docNumber
    };
  };

  // Direct Recording of Semi-Finished / Stage Output with Auto-Progress Computation
  const recordStepOutputReceipt = (data: {
    projectId: string;
    stepId: string;
    quantityProduced: number;
    quantityScrapped?: number;
    operatorId: string;
    operatorName: string;
    shift?: 'Morning' | 'Evening' | 'Night';
    targetWarehouseId: string;
    sourceWarehouseId?: string;
    machineCode?: string;
    notes?: string;
  }) => {
    const proj = projects.find(p => p.id === data.projectId);
    if (!proj) return { success: false, message: 'پروژه یافت نشد.', newStepProgress: 0, newProjectProgress: 0, isCompleted: false };

    const findStepRec = (steps: ProjectStep[]): ProjectStep | undefined => {
      for (const s of steps) {
        if (s.id === data.stepId) return s;
        const nested = (s.subSteps && s.subSteps.length > 0) ? s.subSteps : s.children;
        if (nested && nested.length > 0) {
          const found = findStepRec(nested);
          if (found) return found;
        }
      }
      return undefined;
    };

    const targetStep = findStepRec(proj.steps);
    if (!targetStep) return { success: false, message: 'مرحله پروژه یافت نشد.', newStepProgress: 0, newProjectProgress: 0, isCompleted: false };

    const rawOutputItemId = targetStep.outputItemId || proj.targetFinishedItemId;
    const outputItem = items.find(i => i.id === rawOutputItemId || i.code === rawOutputItemId);
    const outputItemId = outputItem?.id || rawOutputItemId;

    const today = new Date().toLocaleDateString('fa-IR');
    const time = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const qtyScrap = Math.max(0, Number(data.quantityScrapped || 0));
    const qtyProd = Math.max(0, Number(data.quantityProduced || 0));

    if (qtyProd <= 0 && qtyScrap <= 0) {
      return { success: false, message: 'تعداد تولید سالم یا ضایعات باید بزرگ‌تر از صفر باشد.', newStepProgress: 0, newProjectProgress: 0, isCompleted: false };
    }
    if (!data.targetWarehouseId || !warehouses.some(w => w.id === data.targetWarehouseId)) {
      return { success: false, message: 'انبار مقصد معتبر برای دریافت خروجی انتخاب نشده است.', newStepProgress: 0, newProjectProgress: 0, isCompleted: false };
    }

    // 1. Add produced item to targetWarehouseId & log ISO traceability (plus separate Scrap event)
    if (outputItemId) {
      const traces: TraceabilityEvent[] = [];
      if (qtyProd > 0) {
        adjustStock(outputItemId, data.targetWarehouseId, qtyProd);
        traces.push({
          id: makeUid('trc'),
          itemId: outputItemId,
          timestamp: nowTs,
          eventType: 'ProductionOutput',
          sourceWarehouseId: data.sourceWarehouseId,
          targetWarehouseId: data.targetWarehouseId,
          projectId: data.projectId,
          operatorName: data.operatorName,
          quantity: qtyProd,
          details: `دریافت خروجی مرحله «${targetStep.name}» (${qtyProd} سالم / ${qtyScrap} ضایعات)`,
          performedBy: currentUser.fullName,
        });
      }
      if (qtyScrap > 0) {
        const scrapWh = warehouses.find(w => w.isScrap) || warehouses.find(w => w.warehouseType === 'Scrap') || warehouses[0];
        if (scrapWh) {
          adjustStock(outputItemId, scrapWh.id, qtyScrap);
          traces.push({
            id: makeUid('trc'),
            itemId: outputItemId,
            timestamp: nowTs,
            eventType: 'Scrap',
            sourceWarehouseId: data.sourceWarehouseId,
            targetWarehouseId: scrapWh.id,
            projectId: data.projectId,
            operatorName: data.operatorName,
            quantity: qtyScrap,
            details: `ثبت ضایعات مرحله «${targetStep.name}» در انبار ضایعات (${scrapWh.name})`,
            performedBy: currentUser.fullName,
          });
        }
      }
      if (traces.length > 0) {
        setTraceabilityEvents(t => [...traces, ...t]);
      }
    }

    // 2. Create ProductionLog
    const prodLog: ProductionLog = {
      id: makeUid('prod'),
      operatorId: data.operatorId,
      operatorName: data.operatorName,
      shift: data.shift || 'Morning',
      projectId: data.projectId,
      stepId: data.stepId,
      finishedItemId: outputItemId || '',
      quantityProduced: qtyProd,
      quantityScrapped: qtyScrap,
      date: today,
      time: time,
      machineCode: data.machineCode || 'LINE-PROD',
      sourceWarehouseId: data.sourceWarehouseId || warehouses[0]?.id || '',
      targetWarehouseId: data.targetWarehouseId,
      notes: data.notes,
      registeredBy: currentUser.fullName,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setProductionLogs(prev => [prodLog, ...prev]);

    // 3. Update Operator Stats
    if (data.operatorId && qtyProd > 0) {
      setOperators(prev => prev.map(op => op.id === data.operatorId ? {
        ...op,
        totalProducedPieces: (op.totalProducedPieces || 0) + qtyProd
      } : op));
    }

    // 4. Compute updated project & progress SYNCHRONOUSLY before setProjects so return values & audit logs are exact
    let computedStepProgress = 0;
    let computedProjectProgress = 0;
    let isStepComplete = false;
    let becameCompleted = false;

    const updatedProjectsList = projects.map(p => {
      if (p.id !== data.projectId) return p;

      const updateStepProgressRec = (steps: ProjectStep[]): ProjectStep[] => {
        return steps.map(s => {
          if (s.id === data.stepId) {
            const currentDone = (s.completedQuantity || 0) + qtyProd;
            const currentScrap = (s.scrapQuantity || 0) + qtyScrap;
            const targetQty = s.outputQuantity || s.targetQuantity || p.targetQuantity || 1;
            const progress = Math.min(100, Math.round((currentDone / targetQty) * 100));
            const isCompleted = currentDone >= targetQty;
            isStepComplete = isCompleted;
            computedStepProgress = progress;

            return {
              ...s,
              completedQuantity: currentDone,
              scrapQuantity: currentScrap,
              progressPercent: progress,
              status: isCompleted ? 'Completed' : 'InProgress',
              completedDate: isCompleted ? (s.completedDate || today) : s.completedDate,
            };
          }
          if (s.subSteps && s.subSteps.length > 0) {
            const newSubs = updateStepProgressRec(s.subSteps);
            const allSubsDone = newSubs.every(sub => sub.status === 'Completed' || (sub.progressPercent || 0) >= 100);
            const avgSubPrg = Math.round(newSubs.reduce((acc, sub) => acc + (sub.progressPercent || 0), 0) / newSubs.length);
            return {
              ...s,
              subSteps: newSubs,
              progressPercent: allSubsDone ? 100 : (s.completedQuantity ? s.progressPercent : avgSubPrg),
              status: allSubsDone ? 'Completed' : (avgSubPrg > 0 ? 'InProgress' : s.status),
              completedDate: allSubsDone ? (s.completedDate || today) : s.completedDate
            };
          }
          if (s.children && s.children.length > 0) {
            const newChildren = updateStepProgressRec(s.children);
            const allChildDone = newChildren.every(sub => sub.status === 'Completed' || (sub.progressPercent || 0) >= 100);
            const avgChildPrg = Math.round(newChildren.reduce((acc, sub) => acc + (sub.progressPercent || 0), 0) / newChildren.length);
            return {
              ...s,
              children: newChildren,
              progressPercent: allChildDone ? 100 : (s.completedQuantity ? s.progressPercent : avgChildPrg),
              status: allChildDone ? 'Completed' : (avgChildPrg > 0 ? 'InProgress' : s.status),
              completedDate: allChildDone ? (s.completedDate || today) : s.completedDate
            };
          }
          return s;
        });
      };

      const updatedSteps = rollupStepHierarchy(updateStepProgressRec(p.steps), p.targetQuantity || 1, today);
      const { avgProgress, isAllDone } = computeAvgProjectProgress(updatedSteps, p.targetQuantity || 1);
      computedProjectProgress = avgProgress;
      const newProjStatus = isAllDone ? 'Completed' : (avgProgress > 0 && p.status === 'Planning' ? 'Active' : p.status);
      if (isAllDone && p.status !== 'Completed') {
        becameCompleted = true;
      }

      // If step is last step OR explicitly produces the project's target finished item, increment producedQuantity
      const lastStep = updatedSteps[updatedSteps.length - 1];
      const isFinishedOutput =
        lastStep?.id === data.stepId ||
        (!!p.targetFinishedItemId && !!outputItemId && resolveItemId(outputItemId) === resolveItemId(p.targetFinishedItemId));
      const newProduced = isFinishedOutput ? ((p.producedQuantity || 0) + qtyProd) : p.producedQuantity;

      return {
        ...p,
        steps: updatedSteps,
        producedQuantity: newProduced,
        progressPercent: avgProgress,
        status: newProjStatus
      };
    });

    setProjects(updatedProjectsList);
    pushStateToServer({ projects: updatedProjectsList });

    if (becameCompleted) {
      sendSystemNotification({
        type: 'ProjectFinished',
        title: 'تکمیل کامل پروژه تولید',
        message: `تمامی مراحل پروژه «${proj.name}» (${proj.code}) تکمیل و پیشرفت به ۱۰۰٪ رسید.`,
        linkTab: 'projects',
        priority: 'normal',
        senderName: currentUser.fullName
      });
    }

    // 5. Automated Contractor Wage & Scrap Penalty Accounting Ledger Integration (pro-rata & independent penalty)
    if (targetStep.isOutsourced && targetStep.contractorId && (qtyProd > 0 || qtyScrap > 0)) {
      const stepContract = contractorContracts.find(
        c => c.contractorId === targetStep.contractorId && c.projectId === data.projectId && c.stepId === targetStep.id && c.status === 'Active'
      );
      const projContract = contractorContracts.find(
        c => c.contractorId === targetStep.contractorId && c.projectId === data.projectId && c.status === 'Active'
      );
      const generalContract = contractorContracts.find(
        c => c.contractorId === targetStep.contractorId && !c.projectId && c.status === 'Active'
      );
      const activeContract = stepContract || projContract || generalContract;

      const contObj = contractors.find(c => c.id === targetStep.contractorId);
      const unitWage = activeContract?.wagePerUnit || targetStep.contractorCost || targetStep.outsourcingCost || contObj?.defaultUnitWage || 0;
      const newContractorTxs: ContractorFinancialTransaction[] = [];

      if (qtyProd > 0 && unitWage > 0) {
        const totalWage = qtyProd * unitWage;
        const txDocNumber = `WAG-PRJ-${proj.code}-${String(Date.now()).slice(-4)}${Math.floor(10 + Math.random() * 89)}`;
        newContractorTxs.push({
          id: makeUid('ctx-auto'),
          docNumber: txDocNumber,
          date: today,
          contractorId: targetStep.contractorId,
          contractId: activeContract?.id,
          projectId: data.projectId,
          stepId: data.stepId,
          type: 'WagePayable',
          description: `کارمزد تولید مرحله «${targetStep.name}» در پروژه «${proj.name}» (تعداد: ${qtyProd.toLocaleString('fa-IR')} عدد × نرخ: ${unitWage.toLocaleString('fa-IR')} ریال)`,
          productionQuantity: qtyProd,
          scrapQuantity: qtyScrap,
          unitWage: unitWage,
          debit: 0,
          credit: totalWage,
          registeredBy: `سیستم خودکار انبارداری (${currentUser.fullName})`,
          notes: `سند صورتحساب متناظر با تحویل خروجی مرحله در پروژه ${proj.code}`,
          createdAt: new Date().toISOString().substring(0, 10),
        });
        addAudit(
          'صدور خودکار سند کارمزد پیمانکار',
          'ContractorFinancialTransaction',
          txDocNumber,
          `بستانکار شدن پیمانکار بابت پروژه ${proj.name} به مبلغ ${totalWage.toLocaleString('fa-IR')} ریال (${qtyProd} عدد × ${unitWage.toLocaleString('fa-IR')} ریال)`
        );
      }

      if (activeContract?.scrapPenaltyPerUnit && activeContract.scrapPenaltyPerUnit > 0 && qtyScrap > 0) {
        const penaltyAmount = qtyScrap * activeContract.scrapPenaltyPerUnit;
        const penaltyDocNumber = `PEN-${proj.code}-${String(Date.now()).slice(-4)}${Math.floor(10 + Math.random() * 89)}`;
        newContractorTxs.push({
          id: makeUid('ctx-pen'),
          docNumber: penaltyDocNumber,
          date: today,
          contractorId: targetStep.contractorId,
          contractId: activeContract.id,
          projectId: data.projectId,
          stepId: data.stepId,
          type: 'ScrapPenalty',
          description: `کسر جریمه ضایعات نامنطبق مرحله «${targetStep.name}» در پروژه «${proj.name}» (${qtyScrap.toLocaleString('fa-IR')} عدد × جریمه: ${activeContract.scrapPenaltyPerUnit.toLocaleString('fa-IR')} ریال)`,
          scrapQuantity: qtyScrap,
          debit: penaltyAmount,
          credit: 0,
          registeredBy: `سیستم خودکار انبارداری (${currentUser.fullName})`,
          notes: `کسر جریمه ضایعات پروژه ${proj.code}`,
          createdAt: new Date().toISOString().substring(0, 10),
        });
        addAudit(
          'صدور خودکار سند جریمه ضایعات پیمانکار',
          'ContractorFinancialTransaction',
          penaltyDocNumber,
          `بدهکار شدن پیمانکار بابت ضایعات پروژه ${proj.name} به مبلغ ${penaltyAmount.toLocaleString('fa-IR')} ریال`
        );
      }

      if (newContractorTxs.length > 0) {
        setContractorTransactions(prev => [...newContractorTxs, ...prev]);
      }
    }

    addAudit(
      'ثبت دریافت خروجی مرحله پروژه',
      'ProjectStep',
      data.stepId,
      `دریافت ${qtyProd} عدد خروجی (${qtyScrap} ضایعات) مرحله «${targetStep.name}» (پیشرفت مرحله: ${computedStepProgress}٪ | پیشرفت کل پروژه: ${computedProjectProgress}٪)`
    );

    return {
      success: true,
      message: `دریافت ${qtyProd} عدد محصول سالم${qtyScrap > 0 ? ` و ${qtyScrap} ضایعات` : ''} با موفقیت ثبت شد. درصد پیشرفت این مرحله به ${computedStepProgress}٪ و درصد پیشرفت کل پروژه به ${computedProjectProgress}٪ رسید.`,
      newStepProgress: computedStepProgress,
      newProjectProgress: computedProjectProgress,
      isCompleted: isStepComplete,
    };
  };

  const addProjectSubStep = (projectId: string, parentStepId: string, subStepData: Omit<ProjectStep, 'id'>) => {
    const newSubStepId = makeUid('step');

    const addSubStepRecursively = (steps: ProjectStep[], parentId: string): ProjectStep[] => {
      return steps.map(s => {
        if (s.id === parentId) {
          const existingSub = s.subSteps || [];
          const nextIdx = existingSub.length + 1;
          const nextStep: ProjectStep = {
            ...subStepData,
            id: newSubStepId,
            parentId,
            stepNumber: nextIdx,
            stepCode: s.stepCode ? `${s.stepCode}.${nextIdx}` : undefined,
          };
          const nextSubs = [...existingSub, nextStep];
          const allSubsDone = nextSubs.every(sub => sub.status === 'Completed' || (sub.progressPercent || 0) >= 100);
          const avgSubPrg = Math.round(nextSubs.reduce((acc, sub) => acc + (sub.progressPercent || 0), 0) / nextSubs.length);
          return {
            ...s,
            subSteps: nextSubs,
            status: allSubsDone ? 'Completed' : (avgSubPrg > 0 ? 'InProgress' : 'Pending'),
            progressPercent: allSubsDone ? 100 : avgSubPrg,
          };
        }
        const next: ProjectStep = { ...s };
        if (s.subSteps && s.subSteps.length > 0) {
          next.subSteps = addSubStepRecursively(s.subSteps, parentId);
        }
        if (s.children && s.children.length > 0) {
          next.children = addSubStepRecursively(s.children, parentId);
        }
        return next;
      });
    };

    setProjects(prev => {
      const nextProjects = prev.map(p => {
        if (p.id !== projectId) return p;
        const updatedSteps = addSubStepRecursively(p.steps, parentStepId);
        const { avgProgress, isAllDone } = computeAvgProjectProgress(updatedSteps, p.targetQuantity || 1);
        return {
          ...p,
          steps: updatedSteps,
          progressPercent: avgProgress,
          status: p.status === 'Completed' && !isAllDone ? 'Active' : p.status,
        };
      });
      pushStateToServer({ projects: nextProjects });
      return nextProjects;
    });
    addAudit('افزودن زیرمرحله به پروژه', 'ProjectStep', newSubStepId, `ایجاد زیرمرحله ${subStepData.name || subStepData.title}`);
  };

  // Stock Counting Sessions
  const createStockCountingSession = (sessionData: Omit<StockCountingSession, 'id' | 'createdAt'>) => {
    const newSession: StockCountingSession = {
      ...sessionData,
      id: `sc-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setStockCountings(prev => [newSession, ...prev]);
    addAudit('ایجاد دوره انبارگردانی', 'StockCounting', newSession.sessionNumber, `شروع دوره انبارگردانی برای انبار ${newSession.warehouseId}`);
  };

  const updateStockCountItem = (
    sessionId: string,
    itemId: string,
    physicalQty: number,
    notes?: string,
    firstCount?: number,
    secondCount?: number,
    finalCount?: number,
    thirdCount?: number,
    tagNumber?: string
  ) => {
    setStockCountings(prev => prev.map(s => {
      if (s.id !== sessionId) return s;
      const updatedItems = s.items.map(it => {
        if (it.itemId !== itemId) return it;
        const fCount = firstCount !== undefined ? firstCount : (it.firstCount ?? physicalQty);
        const sCount = secondCount !== undefined ? secondCount : (it.secondCount ?? physicalQty);
        const tCount = thirdCount !== undefined ? thirdCount : it.thirdCount;
        const fnlCount = finalCount !== undefined ? finalCount : (tCount !== undefined ? tCount : (sCount !== undefined ? sCount : fCount));
        
        const diff = fnlCount - it.systemQuantity;
        return {
          ...it,
          firstCount: fCount,
          secondCount: sCount,
          thirdCount: tCount,
          finalCount: fnlCount,
          physicalQuantity: fnlCount,
          difference: diff,
          variance: diff, // set both for compatibility
          tagNumber: tagNumber !== undefined ? tagNumber : it.tagNumber,
          notes: notes !== undefined ? notes : it.notes,
        };
      });
      return { ...s, items: updatedItems };
    }));
  };

  const applyStockCountingAdjustments = (sessionId: string) => {
    const targetSession = stockCountings.find(s => s.id === sessionId);
    if (!targetSession || targetSession.status === 'Applied') return;

    const todayFa = new Date().toLocaleDateString('fa-IR');
    const todayIso = new Date().toISOString().substring(0, 10);
    const nowIsoTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const surplusItems: { itemId: string; quantity: number; unitPrice: number; notes?: string }[] = [];
    const deficitItems: { itemId: string; quantity: number; unitPrice: number; notes?: string }[] = [];
    const newTraceEvents: TraceabilityEvent[] = [];

    // Apply inventory adjustments ONLY for items that were actually counted
    targetSession.items.forEach(it => {
      const isCounted =
        it.firstCount !== undefined ||
        it.secondCount !== undefined ||
        it.thirdCount !== undefined ||
        it.finalCount !== undefined;
      if (!isCounted) return;

      const countedQty =
        it.finalCount !== undefined
          ? it.finalCount
          : it.thirdCount !== undefined
          ? it.thirdCount
          : it.secondCount !== undefined
          ? it.secondCount
          : (it.firstCount as number);

      const diff = countedQty - it.systemQuantity;
      if (diff !== 0) {
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, targetSession.warehouseId, diff);
        const itemObj = items.find(i => i.id === canonicalItemId);
        const uPrice = itemObj?.unitPrice || itemObj?.price || 0;
        if (diff > 0) {
          surplusItems.push({
            itemId: canonicalItemId,
            quantity: diff,
            unitPrice: uPrice,
            notes: `مازاد شمارش انبارگردانی (${targetSession.sessionNumber}) - تگ: ${it.tagNumber || '-'}`
          });
        } else {
          deficitItems.push({
            itemId: canonicalItemId,
            quantity: Math.abs(diff),
            unitPrice: uPrice,
            notes: `کسری شمارش انبارگردانی (${targetSession.sessionNumber}) - تگ: ${it.tagNumber || '-'}`
          });
        }
        newTraceEvents.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowIsoTs,
          eventType: 'Adjustment',
          targetWarehouseId: targetSession.warehouseId,
          docNumber: targetSession.sessionNumber,
          quantity: diff > 0 ? diff : -Math.abs(diff),
          details: `تطبیق انبارگردانی (${diff > 0 ? '+' : ''}${diff} عدد)`,
          performedBy: currentUser.fullName,
        });
      }
    });

    if (newTraceEvents.length > 0) {
      setTraceabilityEvents(t => [...newTraceEvents, ...t]);
    }

    let surplusDocNumber: string | undefined;
    let deficitDocNumber: string | undefined;

    if (surplusItems.length > 0) {
      surplusDocNumber = `ADJ-IN-${targetSession.sessionNumber}`;
      const surplusDoc: StockInDoc = {
        id: makeUid('in-adj'),
        docNumber: surplusDocNumber,
        date: todayFa,
        supplier: `سند تعدیل مازاد انبارگردانی (${targetSession.sessionNumber})`,
        registeredBy: currentUser.fullName,
        warehouseId: targetSession.warehouseId,
        warehouseName: targetSession.warehouseName,
        entryType: 'StockAdjustment',
        status: 'Confirmed',
        items: surplusItems,
        notes: `صادر شده به صورت خودکار بابت مازاد انبارگردانی دوره ${targetSession.title}`,
        createdAt: todayIso
      };
      setStockInDocs(prev => [surplusDoc, ...prev]);
    }

    if (deficitItems.length > 0) {
      deficitDocNumber = `ADJ-OUT-${targetSession.sessionNumber}`;
      const deficitDoc: StockOutDoc = {
        id: makeUid('out-adj'),
        docNumber: deficitDocNumber,
        date: todayFa,
        recipient: `سند تعدیل کسری انبارگردانی (${targetSession.sessionNumber})`,
        registeredBy: currentUser.fullName,
        warehouseId: targetSession.warehouseId,
        exitType: 'StockAdjustment',
        status: 'Confirmed',
        items: deficitItems,
        notes: `صادر شده به صورت خودکار بابت کسری انبارگردانی دوره ${targetSession.title}`,
        createdAt: todayIso
      };
      setStockOutDocs(prev => [deficitDoc, ...prev]);
    }

    setStockCountings(prev => prev.map(s => s.id === sessionId ? {
      ...s,
      status: 'Applied',
      endDate: s.endDate || todayFa,
      surplusDocNumber: surplusDocNumber || s.surplusDocNumber,
      deficitDocNumber: deficitDocNumber || s.deficitDocNumber
    } : s));
    addAudit(
      'اعمال مغایرت‌های انبارگردانی و صدور سند تعدیل',
      'StockCounting',
      targetSession.sessionNumber,
      `اعمال اصلاحات موجودی انبار ${targetSession.warehouseName} (سند مازاد: ${surplusDocNumber || 'ندارد'} | سند کسری: ${deficitDocNumber || 'ندارد'})`
    );
  };

  // Fiscal Year & Automated Year-End Rollover Engine
  const createFiscalYear = (fyData: Omit<FiscalYear, 'id' | 'createdAt'>) => {
    const newFy: FiscalYear = {
      ...fyData,
      id: `fy-${fyData.yearCode}-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10)
    };
    setFiscalYears(prev => [newFy, ...prev]);
    addAudit('تعریف سال مالی جدید', 'FiscalYear', newFy.yearCode, `ایجاد ${newFy.title}`);
  };

  const closeFiscalYearAndRollover = (data: {
    closingYearId: string;
    nextYearCode: string;
    nextYearTitle: string;
    nextYearStartDate: string;
    nextYearEndDate: string;
    notes?: string;
  }) => {
    const targetFy = fiscalYears.find(f => f.id === data.closingYearId);
    if (!targetFy) {
      return {
        success: false,
        message: 'سال مالی مورد نظر یافت نشد.',
        closingDocsCount: 0,
        openingDocsCount: 0,
        totalValuation: 0
      };
    }

    if (targetFy.status === 'Closed') {
      return {
        success: false,
        message: 'این سال مالی قبلاً بسته شده است.',
        closingDocsCount: 0,
        openingDocsCount: 0,
        totalValuation: 0
      };
    }

    const todayFa = new Date().toLocaleDateString('fa-IR');
    const todayIso = new Date().toISOString().substring(0, 10);

    // Group positive inventory balances by warehouse
    const activeBalances = inventory.filter(inv => inv.quantity > 0);
    const snapshotBalances: InventoryBalance[] = activeBalances.map(inv => ({ ...inv }));

    let totalEndingQuantity = 0;
    let totalEndingValuation = 0;
    const distinctItemIds = new Set<string>();

    const closingDocs: StockOutDoc[] = [];
    const openingDocs: StockInDoc[] = [];
    const closingDocNumbers: string[] = [];
    const openingDocNumbers: string[] = [];
    const newTraceEvents: TraceabilityEvent[] = [];

    warehouses.forEach(wh => {
      const whBalances = activeBalances.filter(b => b.warehouseId === wh.id);
      if (whBalances.length === 0) return;

      const docItems = whBalances.map(b => {
        const itemObj = items.find(i => i.id === b.itemId);
        const uPrice = itemObj?.unitPrice || 0;
        totalEndingQuantity += b.quantity;
        totalEndingValuation += b.quantity * uPrice;
        distinctItemIds.add(b.itemId);
        return {
          itemId: b.itemId,
          quantity: b.quantity,
          unitPrice: uPrice,
          notes: `مانده قطعی انتقال یافته از ${targetFy.title} به ${data.nextYearTitle}`
        };
      });

      const clsDocNum = `CLS-${targetFy.yearCode}-${wh.code}`;
      const opnDocNum = `OPN-${data.nextYearCode}-${wh.code}`;
      closingDocNumbers.push(clsDocNum);
      openingDocNumbers.push(opnDocNum);

      closingDocs.push({
        id: `out-cls-${targetFy.yearCode}-${wh.id}-${Date.now()}`,
        docNumber: clsDocNum,
        date: targetFy.endDate || todayFa,
        recipient: `سند اختتامیه ${targetFy.title} (انتقال به ${data.nextYearTitle})`,
        registeredBy: currentUser.fullName,
        warehouseId: wh.id,
        exitType: 'ClosingBalance',
        status: 'Confirmed',
        items: docItems,
        notes: data.notes || `سند اختتامیه پایان دوره مالی ${targetFy.title} برای انبار ${wh.name}`,
        createdAt: todayIso
      });

      openingDocs.push({
        id: `in-opn-${data.nextYearCode}-${wh.id}-${Date.now()}`,
        docNumber: opnDocNum,
        date: data.nextYearStartDate || todayFa,
        supplier: `سند افتتاحیه ${data.nextYearTitle} (منتقل شده از ${targetFy.title})`,
        registeredBy: currentUser.fullName,
        warehouseId: wh.id,
        warehouseName: wh.name,
        entryType: 'OpeningBalance',
        fiscalYearId: `fy-${data.nextYearCode}`,
        status: 'Confirmed',
        items: docItems,
        notes: data.notes || `سند افتتاحیه ابتدای دوره مالی ${data.nextYearTitle} برای انبار ${wh.name}`,
        createdAt: todayIso
      });

      const rolloverIsoTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      docItems.forEach(di => {
        newTraceEvents.push({
          id: makeUid('trc-fy'),
          itemId: di.itemId,
          timestamp: rolloverIsoTs,
          eventType: 'Adjustment',
          sourceWarehouseId: wh.id,
          targetWarehouseId: wh.id,
          docNumber: `${clsDocNum} -> ${opnDocNum}`,
          quantity: 0,
          details: `بستن سال مالی ${targetFy.yearCode} (اختتامیه ${clsDocNum}) و انتقال مانده ${di.quantity} عدد به افتتاحیه ${data.nextYearCode} (${opnDocNum})`,
          performedBy: currentUser.fullName
        });
      });
    });

    if (closingDocs.length > 0) {
      setStockOutDocs(prev => [...closingDocs, ...prev]);
    }
    if (openingDocs.length > 0) {
      setStockInDocs(prev => [...openingDocs, ...prev]);
    }
    if (newTraceEvents.length > 0) {
      setTraceabilityEvents(prev => [...newTraceEvents, ...prev]);
    }

    const newActiveFy: FiscalYear = {
      id: `fy-${data.nextYearCode}`,
      yearCode: data.nextYearCode,
      title: data.nextYearTitle,
      startDate: data.nextYearStartDate,
      endDate: data.nextYearEndDate,
      status: 'Active',
      openingDocNumbers,
      notes: `افتتاح خودکار پس از بستن ${targetFy.title}`,
      createdAt: todayIso
    };

    setFiscalYears(prev => {
      const updated = prev.map(f => {
        if (f.id !== data.closingYearId) return f;
        return {
          ...f,
          status: 'Closed' as const,
          closedAt: todayFa,
          closedBy: currentUser.fullName,
          closingDocNumbers,
          openingDocNumbers,
          totalEndingItemsCount: distinctItemIds.size,
          totalEndingQuantity,
          totalEndingValuation,
          snapshotBalances,
          notes: data.notes || f.notes
        };
      });
      const existsNext = updated.some(f => f.yearCode === data.nextYearCode);
      return existsNext
        ? updated.map(f => f.yearCode === data.nextYearCode ? { ...f, status: 'Active' as const, openingDocNumbers } : f)
        : [newActiveFy, ...updated];
    });

    addAudit(
      'بستن سال مالی و صدور اسناد اختتامیه و افتتاحیه',
      'FiscalYear',
      `${targetFy.yearCode}->${data.nextYearCode}`,
      `بستن ${targetFy.title} و صدور ${closingDocs.length} سند اختتامیه و ${openingDocs.length} سند افتتاحیه برای ${data.nextYearTitle} به ارزش کل ${totalEndingValuation.toLocaleString('fa-IR')} ریال`
    );

    return {
      success: true,
      message: `سال مالی «${targetFy.title}» با موفقیت بسته و آرشیو شد. تعداد ${closingDocs.length} سند اختتامیه و ${openingDocs.length} سند افتتاحیه برای «${data.nextYearTitle}» به صورت خودکار صادر گردید.`,
      closingDocsCount: closingDocs.length,
      openingDocsCount: openingDocs.length,
      totalValuation: totalEndingValuation
    };
  };

  const updateStockCountingSession = (sessionId: string, updated: Partial<StockCountingSession>) => {
    setStockCountings(prev => prev.map(s => s.id === sessionId ? { ...s, ...updated } : s));
    addAudit('ویرایش دوره انبارگردانی', 'StockCounting', sessionId, 'به‌روزرسانی مشخصات دوره انبارگردانی');
  };

  const deleteStockCountingSession = (sessionId: string) => {
    const target = stockCountings.find(s => s.id === sessionId);
    setStockCountings(prev => prev.filter(s => s.id !== sessionId));
    addAudit('حذف دوره انبارگردانی', 'StockCounting', sessionId, `حذف دوره ${target?.sessionNumber || sessionId}`);
  };

  // Stock In Document
  const createStockInDoc = (docData: Omit<StockInDoc, 'id' | 'createdAt'>) => {
    const newDoc: StockInDoc = {
      ...docData,
      id: makeUid('in'),
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setStockInDocs(prev => [newDoc, ...prev]);

    // Only apply stock & traceability when document is Confirmed (not Draft)
    if (newDoc.status !== 'Draft') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      newDoc.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, newDoc.warehouseId, qty);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'StockIn',
          targetWarehouseId: newDoc.warehouseId,
          docNumber: newDoc.docNumber,
          quantity: qty,
          details: `رسید ورودی (${newDoc.entryType}) - تامین‌کننده: ${newDoc.supplier}`,
          performedBy: newDoc.registeredBy,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    addAudit('ثبت رسید ورود به انبار', 'StockInDoc', newDoc.docNumber, `ورودی به انبار ${newDoc.warehouseId} (وضعیت: ${newDoc.status})`);
  };

  const updateStockInDoc = (id: string, updated: Partial<StockInDoc>) => {
    const existing = stockInDocs.find(d => d.id === id);
    if (!existing) return;

    const nextDoc: StockInDoc = { ...existing, ...updated };
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const traces: TraceabilityEvent[] = [];

    // Reverse previous Confirmed stock impact before applying updated doc
    if (existing.status !== 'Draft') {
      existing.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, existing.warehouseId, -qty);
      });
    }

    if (nextDoc.status !== 'Draft') {
      nextDoc.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, nextDoc.warehouseId, qty);
        const isConfirmingDraft = existing.status === 'Draft';
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: isConfirmingDraft ? 'StockIn' : 'Adjustment',
          targetWarehouseId: nextDoc.warehouseId,
          docNumber: nextDoc.docNumber,
          quantity: qty,
          details: isConfirmingDraft
            ? `تایید نهایی رسید ورودی (${nextDoc.entryType}) - تامین‌کننده: ${nextDoc.supplier}`
            : `اصلاح رسید ورودی (${nextDoc.docNumber}) - (+${qty})`,
          performedBy: currentUser.fullName,
        });
      });
    }

    if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    setStockInDocs(prev => prev.map(d => d.id === id ? nextDoc : d));
    addAudit('ویرایش رسید ورود', 'StockInDoc', nextDoc.docNumber, 'به‌روزرسانی رسید ورود به انبار و تطبیق موجودی');
  };

  const deleteStockInDoc = (id: string) => {
    const target = stockInDocs.find(d => d.id === id);
    if (!target) return;

    if (target.status !== 'Draft') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      target.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, target.warehouseId, -qty);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Adjustment',
          sourceWarehouseId: target.warehouseId,
          docNumber: target.docNumber,
          quantity: -qty,
          details: `برگشت موجودی بابت حذف رسید ورود (${target.docNumber}) - (-${qty})`,
          performedBy: currentUser.fullName,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    setStockInDocs(prev => prev.filter(d => d.id !== id));
    addAudit('حذف رسید ورود', 'StockInDoc', target.docNumber, `حذف رسید ${target.docNumber} و اصلاح موجودی`);
  };

  // Stock Out Document
  const createStockOutDoc = (docData: Omit<StockOutDoc, 'id' | 'createdAt'>) => {
    const newDoc: StockOutDoc = {
      ...docData,
      id: makeUid('out'),
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setStockOutDocs(prev => [newDoc, ...prev]);

    // Only apply stock & traceability when document is Confirmed (not Draft)
    if (newDoc.status !== 'Draft') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      newDoc.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, newDoc.warehouseId, -qty);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: newDoc.exitType === 'Scrap' ? 'Scrap' : 'StockOut',
          sourceWarehouseId: newDoc.warehouseId,
          docNumber: newDoc.docNumber,
          quantity: qty,
          details: `حواله خروج (${newDoc.exitType}) - تحویل به: ${newDoc.recipient}`,
          performedBy: newDoc.registeredBy,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    addAudit('ثبت حواله خروج از انبار', 'StockOutDoc', newDoc.docNumber, `خروج از انبار ${newDoc.warehouseId} (وضعیت: ${newDoc.status})`);
  };

  const updateStockOutDoc = (id: string, updated: Partial<StockOutDoc>) => {
    const existing = stockOutDocs.find(d => d.id === id);
    if (!existing) return;

    const nextDoc: StockOutDoc = { ...existing, ...updated };
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const traces: TraceabilityEvent[] = [];

    // Restore previous Confirmed stock deduction before applying updated doc
    if (existing.status !== 'Draft') {
      existing.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, existing.warehouseId, qty);
      });
    }

    if (nextDoc.status !== 'Draft') {
      nextDoc.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, nextDoc.warehouseId, -qty);
        const isConfirmingDraft = existing.status === 'Draft';
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: isConfirmingDraft ? (nextDoc.exitType === 'Scrap' ? 'Scrap' : 'StockOut') : 'Adjustment',
          sourceWarehouseId: nextDoc.warehouseId,
          docNumber: nextDoc.docNumber,
          quantity: isConfirmingDraft ? qty : -qty,
          details: isConfirmingDraft
            ? `تایید نهایی حواله خروج (${nextDoc.exitType}) - تحویل به: ${nextDoc.recipient}`
            : `اصلاح حواله خروج (${nextDoc.docNumber}) - (-${qty})`,
          performedBy: currentUser.fullName,
        });
      });
    }

    if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    setStockOutDocs(prev => prev.map(d => d.id === id ? nextDoc : d));
    addAudit('ویرایش حواله خروج', 'StockOutDoc', nextDoc.docNumber, 'به‌روزرسانی حواله خروج از انبار و تطبیق موجودی');
  };

  const deleteStockOutDoc = (id: string) => {
    const target = stockOutDocs.find(d => d.id === id);
    if (!target) return;

    if (target.status !== 'Draft') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      target.items.forEach(it => {
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) return;
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, target.warehouseId, qty);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Adjustment',
          targetWarehouseId: target.warehouseId,
          docNumber: target.docNumber,
          quantity: qty,
          details: `برگشت موجودی بابت حذف حواله خروج (${target.docNumber}) - (+${qty})`,
          performedBy: currentUser.fullName,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    setStockOutDocs(prev => prev.filter(d => d.id !== id));
    addAudit('حذف حواله خروج', 'StockOutDoc', target.docNumber, `حذف حواله ${target.docNumber} و بازگردانی موجودی`);
  };

  // Warehouse Transfer
  const createTransfer = (transferData: Omit<WarehouseTransfer, 'id' | 'createdAt'>) => {
    const newTransfer: WarehouseTransfer = {
      ...transferData,
      id: makeUid('tr'),
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setTransfers(prev => [newTransfer, ...prev]);

    if (transferData.status === 'Completed' || transferData.status === 'InTransit') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      transferData.items.forEach(it => {
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, transferData.sourceWarehouseId, -it.quantity);
        if (transferData.status === 'Completed') {
          adjustStock(canonicalItemId, transferData.targetWarehouseId, it.quantity);
        }
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Transfer',
          sourceWarehouseId: transferData.sourceWarehouseId,
          targetWarehouseId: transferData.targetWarehouseId,
          docNumber: transferData.docNumber,
          quantity: it.quantity,
          details: `انتقال بین انبار - مسئول: ${transferData.handlerName}`,
          performedBy: transferData.requestedBy || transferData.dispatchedBy || currentUser.fullName,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    // Notification for Central Warehouse (Pending) or Destination Warehouse (InTransit)
    if (transferData.status === 'Pending') {
      sendSystemNotification({
        type: 'TransferAlert',
        title: 'درخواست جدید کالا از انبار مرکزی',
        message: `درخواست انتقال ${newTransfer.docNumber} توسط ${newTransfer.requestedBy} برای پروژه ${newTransfer.projectName || 'مرتبط'} در کارتابل قرار گرفت.`,
        linkTab: 'transfers',
        targetRole: 'WarehouseManager',
        priority: 'high',
        senderName: newTransfer.requestedBy
      });
    } else if (transferData.status === 'InTransit') {
      const tgtWhName = warehouses.find(w => w.id === newTransfer.targetWarehouseId)?.name || 'انبار مقصد';
      sendSystemNotification({
        type: 'TransferDispatched',
        title: 'حواله در راه (کارتابل دریافت انبار مقصد)',
        message: `حواله انتقال ${newTransfer.docNumber}${newTransfer.projectName ? ` برای پروژه ${newTransfer.projectName}` : ''} صادر شد و در کارتابل دریافت «${tgtWhName}» قرار گرفت.`,
        linkTab: 'transfers',
        targetRole: 'Storekeeper',
        priority: 'urgent',
        senderName: newTransfer.requestedBy
      });
    }

    addAudit('ثبت درخواست/حواله انتقال بین انبارها', 'WarehouseTransfer', newTransfer.docNumber, `انتقال از ${transferData.sourceWarehouseId} به ${transferData.targetWarehouseId} (وضعیت: ${transferData.status})`);
  };

  const dispatchTransfer = (
    id: string, 
    details: { dispatchedBy: string; handlerName: string; driverPhone?: string; vehicleNumber?: string; notes?: string }
  ) => {
    const target = transfers.find(t => t.id === id);
    // Idempotency guard: only Pending transfers may be dispatched
    if (!target || target.status !== 'Pending') return;

    const todayDate = new Date().toLocaleDateString('fa-IR');
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const traces: TraceabilityEvent[] = [];

    // Deduct stock from source warehouse
    target.items.forEach(it => {
      const canonicalItemId = resolveItemId(it.itemId);
      adjustStock(canonicalItemId, target.sourceWarehouseId, -it.quantity);
      traces.push({
        id: makeUid('trc'),
        itemId: canonicalItemId,
        timestamp: nowTs,
        eventType: 'Transfer',
        sourceWarehouseId: target.sourceWarehouseId,
        targetWarehouseId: target.targetWarehouseId,
        docNumber: target.docNumber,
        quantity: it.quantity,
        details: `خروج از انبار مبدا (صدور حواله ارسال به انبار مقصد) - مسئول حمل: ${details.handlerName}`,
        performedBy: details.dispatchedBy,
      });
    });
    if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);

    setTransfers(prev => prev.map(t => {
      if (t.id !== id) return t;
      return {
        ...t,
        status: 'InTransit',
        dispatchedBy: details.dispatchedBy,
        dispatchDate: todayDate,
        handlerName: details.handlerName,
        driverPhone: details.driverPhone || t.driverPhone,
        vehicleNumber: details.vehicleNumber || t.vehicleNumber,
        notes: details.notes ? `${t.notes ? t.notes + ' | ' : ''}${details.notes}` : t.notes,
      };
    }));

    // Notification for Destination Warehouse / Project Manager
    sendSystemNotification({
      type: 'TransferAlert',
      title: 'محموله جدید در راه است (کارتابل دریافت)',
      message: `حواله انتقال ${target.docNumber} توسط (${details.dispatchedBy}) ارسال شد و در کارتابل دریافت قرار گرفت.`,
      linkTab: 'transfers',
      priority: 'urgent',
      senderName: details.dispatchedBy
    });

    addAudit('تایید ارسال و صدور حواله انتقال', 'WarehouseTransfer', target.docNumber, `خروج از انبار مبدا و ارسال به انبار ${target.targetWarehouseId}`);
  };

  const receiveTransfer = (
    id: string, 
    details: { receivedBy: string; notes?: string }
  ) => {
    const target = transfers.find(t => t.id === id);
    // Idempotency guard: only InTransit transfers may be received
    if (!target || target.status !== 'InTransit') return;

    const todayDate = new Date().toLocaleDateString('fa-IR');
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const traces: TraceabilityEvent[] = [];

    // Add stock to target warehouse
    target.items.forEach(it => {
      const canonicalItemId = resolveItemId(it.itemId);
      adjustStock(canonicalItemId, target.targetWarehouseId, it.quantity);
      traces.push({
        id: makeUid('trc'),
        itemId: canonicalItemId,
        timestamp: nowTs,
        eventType: 'StockIn',
        targetWarehouseId: target.targetWarehouseId,
        sourceWarehouseId: target.sourceWarehouseId,
        docNumber: target.docNumber,
        quantity: it.quantity,
        details: `رسید ورود و تحویل در انبار مقصد - تحویل‌گیرنده: ${details.receivedBy}`,
        performedBy: details.receivedBy,
      });
    });
    if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);

    setTransfers(prev => prev.map(t => {
      if (t.id !== id) return t;
      return {
        ...t,
        status: 'Completed',
        receivedBy: details.receivedBy,
        receiveDate: todayDate,
        notes: details.notes ? `${t.notes ? t.notes + ' | ' : ''}${details.notes}` : t.notes,
      };
    }));

    // If this was a project handover transfer, transition stage status and create handover record
    if (target.projectId && target.stepId) {
      const newHandover: MaterialHandover = {
        id: makeUid('hnd'),
        docNumber: target.docNumber,
        shiftSupervisor: target.dispatchedBy || currentUser.fullName,
        salonName: 'سالن تولید',
        operatorId: target.handlerName || 'op-unknown',
        operatorName: target.handlerName || details.receivedBy,
        projectId: target.projectId,
        stepId: target.stepId,
        date: todayDate,
        startTime: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
        sourceWarehouseId: target.sourceWarehouseId,
        createdAt: new Date().toISOString().substring(0, 10),
        items: target.items.map(it => {
          const itemObj = items.find(i => i.id === it.itemId || i.code === it.itemId);
          return {
            itemId: itemObj?.id || it.itemId,
            itemCode: itemObj?.code || '',
            itemName: itemObj?.name || 'قطعه',
            unit: itemObj?.unit || 'عدد',
            quantity: it.quantity,
            notes: it.notes
          };
        }),
      };
      setMaterialHandovers(prev => [newHandover, ...prev]);

      setProjects(prev => {
        const nextProjects = prev.map(p => {
          if (p.id !== target.projectId) return p;
          const updateStepRec = (steps: ProjectStep[]): ProjectStep[] => {
            return steps.map(s => {
              if (s.id === target.stepId) {
                return {
                  ...s,
                  status: s.status === 'Completed' ? 'Completed' : 'InProgress',
                  lastHandoverDate: todayDate,
                  lastHandoverOperator: target.handlerName || details.receivedBy,
                  lastHandoverDocNumber: target.docNumber,
                  progressPercent: s.progressPercent && s.progressPercent > 0 ? s.progressPercent : 15,
                };
              }
              const next: ProjectStep = { ...s };
              if (s.subSteps && s.subSteps.length > 0) {
                next.subSteps = updateStepRec(s.subSteps);
              }
              if (s.children && s.children.length > 0) {
                next.children = updateStepRec(s.children);
              }
              return next;
            });
          };
          const updatedSteps = rollupStepHierarchy(updateStepRec(p.steps), p.targetQuantity || 1, todayDate);
          const { avgProgress } = computeAvgProjectProgress(updatedSteps, p.targetQuantity || 1);
          return {
            ...p,
            steps: updatedSteps,
            progressPercent: avgProgress,
            status: p.status === 'Planning' ? 'Active' : p.status,
          };
        });
        pushStateToServer({ projects: nextProjects });
        return nextProjects;
      });
      addAudit('تحویل قطعات و شروع مرحله پروژه', 'ProjectStep', target.stepId, `تحویل قطعات پس از تایید دو مرحله‌ای حواله ${target.docNumber}`);
    } else if (target.projectId) {
      // BOM Explosion or project-level transfer arrived — ensure project transitions Planning -> Active
      setProjects(prev => {
        const nextProjects = prev.map(p =>
          p.id === target.projectId && p.status === 'Planning' ? { ...p, status: 'Active' as const } : p
        );
        pushStateToServer({ projects: nextProjects });
        return nextProjects;
      });
    }

    // Notification for Requester / Central Warehouse
    sendSystemNotification({
      type: 'TransferAlert',
      title: 'تکمیل حواله انتقال بین انبار',
      message: `حواله ${target.docNumber} در انبار مقصد (${details.receivedBy}) تایید و موجودی ثبت گردید.`,
      linkTab: 'transfers',
      priority: 'normal',
      senderName: details.receivedBy
    });

    addAudit('تایید دریافت و ورود به انبار مقصد', 'WarehouseTransfer', target.docNumber, `تحویل قطعی در انبار ${target.targetWarehouseId}`);
  };

  const rejectTransfer = (id: string, reason: string) => {
    const target = transfers.find(t => t.id === id);
    if (!target || target.status === 'Completed' || target.status === 'Rejected') return;

    // If it was already dispatched, return stock to source & record traceability
    if (target.status === 'InTransit') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      target.items.forEach(it => {
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, target.sourceWarehouseId, it.quantity);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Adjustment',
          targetWarehouseId: target.sourceWarehouseId,
          docNumber: target.docNumber,
          quantity: it.quantity,
          details: `برگشت موجودی بابت رد حواله انتقال (${target.docNumber}) - (+${it.quantity})`,
          performedBy: currentUser.fullName,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    setTransfers(prev => prev.map(t => t.id === id ? { ...t, status: 'Rejected', rejectReason: reason } : t));
    
    sendSystemNotification({
      type: 'TransferAlert',
      title: 'رد درخواست/حواله انتقال',
      message: `حواله ${target.docNumber} به علت: "${reason}" رد شد.`,
      linkTab: 'transfers',
      priority: 'urgent',
      senderName: currentUser.fullName
    });

    addAudit('رد درخواست/حواله انتقال', 'WarehouseTransfer', target.docNumber, `علت رد: ${reason}`);
  };

  const updateTransfer = (id: string, updated: Partial<WarehouseTransfer>) => {
    setTransfers(prev => prev.map(t => t.id === id ? { ...t, ...updated } : t));
    addAudit('ویرایش حواله انتقال', 'WarehouseTransfer', id, 'تغییر مشخصات حواله انتقال');
  };

  const updateTransferStatus = (id: string, status: 'Pending' | 'InTransit' | 'Completed' | 'Rejected') => {
    const target = transfers.find(t => t.id === id);
    if (!target || target.status === status) return;

    const prevStatus = target.status;
    if (status === 'InTransit' && prevStatus === 'Pending') {
      dispatchTransfer(id, {
        dispatchedBy: currentUser.fullName,
        handlerName: target.handlerName || 'مسئول حمل',
      });
      return;
    }
    if (status === 'Completed' && prevStatus === 'InTransit') {
      receiveTransfer(id, {
        receivedBy: currentUser.fullName,
      });
      return;
    }
    if (status === 'Rejected' && (prevStatus === 'Pending' || prevStatus === 'InTransit')) {
      rejectTransfer(id, 'رد‌شده از طریق تغییر وضعیت کارتابل');
      return;
    }

    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const traces: TraceabilityEvent[] = [];

    if (prevStatus === 'Pending' && status === 'Completed') {
      target.items.forEach(it => {
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, target.sourceWarehouseId, -it.quantity);
        adjustStock(canonicalItemId, target.targetWarehouseId, it.quantity);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Transfer',
          sourceWarehouseId: target.sourceWarehouseId,
          targetWarehouseId: target.targetWarehouseId,
          docNumber: target.docNumber,
          quantity: it.quantity,
          details: `تکمیل مستقیم حواله انتقال (${target.docNumber})`,
          performedBy: currentUser.fullName,
        });
      });
    } else if (prevStatus === 'InTransit' && status === 'Pending') {
      target.items.forEach(it => {
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, target.sourceWarehouseId, it.quantity);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Adjustment',
          targetWarehouseId: target.sourceWarehouseId,
          docNumber: target.docNumber,
          quantity: it.quantity,
          details: `بازگشت موجودی به مبدا بابت برگشت حواله به انتظار (${target.docNumber})`,
          performedBy: currentUser.fullName,
        });
      });
    }

    if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    setTransfers(prev => prev.map(t => t.id === id ? { ...t, status } : t));
    addAudit('تغییر وضعیت حواله انتقال', 'WarehouseTransfer', target.docNumber, `وضعیت از ${prevStatus} به ${status} تغییر یافت`);
  };

  const deleteTransfer = (id: string) => {
    const target = transfers.find(t => t.id === id);
    if (!target) return;

    // Return stock to source warehouse if an InTransit transfer is deleted
    if (target.status === 'InTransit') {
      const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const traces: TraceabilityEvent[] = [];
      target.items.forEach(it => {
        const canonicalItemId = resolveItemId(it.itemId);
        adjustStock(canonicalItemId, target.sourceWarehouseId, it.quantity);
        traces.push({
          id: makeUid('trc'),
          itemId: canonicalItemId,
          timestamp: nowTs,
          eventType: 'Adjustment',
          targetWarehouseId: target.sourceWarehouseId,
          docNumber: target.docNumber,
          quantity: it.quantity,
          details: `برگشت موجودی بابت حذف حواله در حال حمل (${target.docNumber}) - (+${it.quantity})`,
          performedBy: currentUser.fullName,
        });
      });
      if (traces.length > 0) setTraceabilityEvents(t => [...traces, ...t]);
    }

    setTransfers(prev => prev.filter(t => t.id !== id));
    addAudit('حذف حواله انتقال', 'WarehouseTransfer', target.docNumber, `حذف حواله ${target.docNumber}`);
  };

  // Purchase Requests
  const createPurchaseRequest = (reqData: Omit<PurchaseRequest, 'id' | 'createdAt'>) => {
    const newReq: PurchaseRequest = {
      ...reqData,
      id: `req-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setPurchaseRequests(prev => [newReq, ...prev]);

    // Send push notification to procurement / management cartable
    sendSystemNotification({
      type: 'RequestSubmitted',
      title: 'درخواست جدید کالا/خرید در کارتابل',
      message: `درخواست شماره ${newReq.requestNumber} توسط ${newReq.requesterName} (واحد: ${newReq.requestingUnit}) ثبت گردید.`,
      linkTab: 'requests',
      targetRole: 'All',
      priority: newReq.urgency === 'Immediate' ? 'urgent' : 'normal',
      senderName: newReq.requesterName
    });

    addAudit('ثبت درخواست کالا', 'PurchaseRequest', newReq.requestNumber, `واحد درخواست‌کننده: ${newReq.requestingUnit}`);
  };

  const updatePurchaseRequest = (id: string, updated: Partial<PurchaseRequest>) => {
    setPurchaseRequests(prev => prev.map(r => r.id === id ? { ...r, ...updated } : r));
    addAudit('ویرایش درخواست خرید', 'PurchaseRequest', id, 'به‌روزرسانی اقلام یا اولویت درخواست');
  };

  const updatePurchaseRequestStatus = (id: string, status: PurchaseRequest['status']) => {
    const req = purchaseRequests.find(r => r.id === id);
    setPurchaseRequests(prev => prev.map(r => r.id === id ? { ...r, status } : r));
    
    if (req) {
      const statusTitleMap: Record<string, string> = {
        'Pending': 'در انتظار بررسی',
        'Approved_InStock': 'تایید شده (موجود در انبار)',
        'Purchase_Needed': 'نیاز به خرید و تامین',
        'Manufacturing_Needed': 'نیاز به تولید داخلی',
        'Fulfilled': 'تحویل کامل / تکمیل شده',
        'Rejected': 'رد شده'
      };
      const statusTitle = statusTitleMap[status] || status;
      sendSystemNotification({
        type: 'RequestApproved',
        title: `وضعیت درخواست ${req.requestNumber}: ${statusTitle}`,
        message: `درخواست شما توسط مدیریت/تدارکات به وضعیت [${statusTitle}] تغییر یافت.`,
        linkTab: 'requests',
        priority: status === 'Fulfilled' ? 'high' : 'normal',
        senderName: currentUser.fullName
      });
    }

    addAudit('بررسی درخواست کالا', 'PurchaseRequest', id, `وضعیت به ${status} به‌روزرسانی شد`);
  };

  const deletePurchaseRequest = (id: string) => {
    const target = purchaseRequests.find(r => r.id === id);
    setPurchaseRequests(prev => prev.filter(r => r.id !== id));
    addAudit('حذف درخواست خرید', 'PurchaseRequest', id, `حذف درخواست ${target?.requestNumber || id}`);
  };

  // Production Logs & Operators
  const updateProductionLog = (id: string, updated: Partial<ProductionLog>) => {
    setProductionLogs(prev => prev.map(l => l.id === id ? { ...l, ...updated } : l));
    addAudit('ویرایش لاگ تولید', 'ProductionLog', id, 'به‌روزرسانی لاگ تولید');
  };

  const deleteProductionLog = (id: string) => {
    const target = productionLogs.find(l => l.id === id);
    setProductionLogs(prev => prev.filter(l => l.id !== id));
    addAudit('حذف لاگ تولید', 'ProductionLog', id, `حذف رکورد تولید ${id}`);
  };

  const addOperator = (opData: Omit<Operator, 'id'>) => {
    const newOp: Operator = {
      ...opData,
      id: `op-${Date.now()}`,
    };
    setOperators(prev => [...prev, newOp]);
    addAudit('تعریف اپراتور جدید', 'Operator', newOp.code, `تعریف اپراتور ${newOp.name}`);
  };

  const updateOperator = (id: string, updated: Partial<Operator>) => {
    setOperators(prev => prev.map(op => op.id === id ? { ...op, ...updated } : op));
    addAudit('ویرایش مشخصات اپراتور', 'Operator', id, 'به‌روزرسانی مشخصات اپراتور');
  };

  const deleteOperator = (id: string) => {
    const target = operators.find(op => op.id === id);
    setOperators(prev => prev.filter(op => op.id !== id));
    addAudit('حذف اپراتور', 'Operator', id, `حذف اپراتور ${target?.name || id}`);
  };

  // CORE AUTOMATIC BOM PRODUCTION ENGINE
  const registerProduction = (data: {
    operatorId: string;
    operatorName: string;
    shift: 'Morning' | 'Evening' | 'Night';
    projectId: string;
    stepId: string;
    finishedItemId: string;
    quantityProduced: number;
    quantityScrapped: number;
    date: string;
    time: string;
    machineCode: string;
    sourceWarehouseId: string;
    targetWarehouseId: string;
    notes?: string;
  }) => {
    const finishedItem = items.find(i => i.id === data.finishedItemId);
    if (!finishedItem) {
      return { success: false, message: 'کالای تولیدی انتخاب شده در سیستم یافت نشد.' };
    }

    // Find target project and step (supporting nested subSteps / children)
    const targetProject = projects.find(p => p.id === data.projectId);
    const findStepRecursive = (steps: ProjectStep[]): ProjectStep | undefined => {
      for (const s of steps) {
        if (s.id === data.stepId) return s;
        const nested = (s.subSteps && s.subSteps.length > 0) ? s.subSteps : s.children;
        if (nested && nested.length > 0) {
          const found = findStepRecursive(nested);
          if (found) return found;
        }
      }
      return undefined;
    };
    const targetStep = targetProject ? findStepRecursive(targetProject.steps) : undefined;

    // Resolve BOM components: priority 1 = step-specific BOM in boms table, priority 2 = inline step.bomItems, priority 3 = finishedItemId BOM
    const stepBom = boms.find(b => b.projectStepId === data.stepId && b.isActive);
    const productBom = boms.find(b => b.finishedItemId === data.finishedItemId && b.isActive);
    const effectiveBomItems = stepBom?.items || (targetStep?.bomItems && targetStep.bomItems.length > 0 ? targetStep.bomItems : productBom?.items) || [];

    const shortages: { itemName: string; required: number; available: number }[] = [];

    if (effectiveBomItems.length > 0) {
      // Check for raw material inventory in sourceWarehouseId
      effectiveBomItems.forEach(bomItem => {
        const totalNeeded = bomItem.quantityNeeded * (data.quantityProduced + data.quantityScrapped);
        const availableQty = getItemQuantityInWarehouse(bomItem.itemId, data.sourceWarehouseId);
        if (availableQty < totalNeeded) {
          const rawItem = items.find(i => i.id === bomItem.itemId);
          shortages.push({
            itemName: rawItem?.name || bomItem.itemId,
            required: totalNeeded,
            available: availableQty,
          });
        }
      });
    }

    if (shortages.length > 0) {
      return {
        success: false,
        message: 'موجودی مواد اولیه بر اساس فرمول ساخت (BOM) در انبار مبدا کافی نمی‌باشد!',
        shortages,
      };
    }

    // Execute Stock Deductions for BOM components with ISO timestamps & canonical IDs
    const nowTs = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const prodTraces: TraceabilityEvent[] = [];

    if (effectiveBomItems.length > 0) {
      effectiveBomItems.forEach(bomItem => {
        const canonicalId = resolveItemId(bomItem.itemId);
        const totalNeeded = bomItem.quantityNeeded * (data.quantityProduced + data.quantityScrapped);
        adjustStock(canonicalId, data.sourceWarehouseId, -totalNeeded);

        prodTraces.push({
          id: makeUid('trc'),
          itemId: canonicalId,
          timestamp: nowTs,
          eventType: 'ProjectConsumption',
          sourceWarehouseId: data.sourceWarehouseId,
          projectId: data.projectId,
          operatorName: data.operatorName,
          quantity: totalNeeded,
          details: `کسر خودکار بر اساس فرمول ساخت BOM جهت تولید ${data.quantityProduced} عدد ${finishedItem.name}${targetStep ? ` (مرحله: ${targetStep.name})` : ''}`,
          performedBy: currentUser.fullName,
        });
      });
    }

    // Add Produced Finished Product to Target Warehouse
    if (data.quantityProduced > 0) {
      adjustStock(data.finishedItemId, data.targetWarehouseId, data.quantityProduced);
    }

    // If Scrapped items exist, add them to scrap warehouse and record Scrap traceability
    if (data.quantityScrapped > 0) {
      const scrapWh = warehouses.find(w => w.isScrap) || warehouses.find(w => w.warehouseType === 'Scrap') || warehouses[0];
      if (scrapWh) {
        adjustStock(data.finishedItemId, scrapWh.id, data.quantityScrapped);
        prodTraces.push({
          id: makeUid('trc'),
          itemId: data.finishedItemId,
          timestamp: nowTs,
          eventType: 'Scrap',
          sourceWarehouseId: data.sourceWarehouseId,
          targetWarehouseId: scrapWh.id,
          projectId: data.projectId,
          operatorName: data.operatorName,
          quantity: data.quantityScrapped,
          details: `ضایعات تولید مستقیم اپراتور (${data.quantityScrapped} عدد) در انبار ضایعات «${scrapWh.name}»`,
          performedBy: currentUser.fullName,
        });
      }
    }

    if (prodTraces.length > 0) {
      setTraceabilityEvents(t => [...prodTraces, ...t]);
    }

    // Create Production Log
    const newProdLog: ProductionLog = {
      id: `prod-${Date.now()}`,
      operatorId: data.operatorId,
      operatorName: data.operatorName,
      shift: data.shift,
      projectId: data.projectId,
      stepId: data.stepId,
      finishedItemId: data.finishedItemId,
      quantityProduced: data.quantityProduced,
      quantityScrapped: data.quantityScrapped,
      date: data.date,
      time: data.time,
      machineCode: data.machineCode,
      sourceWarehouseId: data.sourceWarehouseId,
      targetWarehouseId: data.targetWarehouseId,
      notes: data.notes,
      registeredBy: currentUser.fullName,
      createdAt: new Date().toISOString().substring(0, 10),
    };
    setProductionLogs(prev => [newProdLog, ...prev]);

    // Update Operator Metrics
    setOperators(prev => prev.map(op => {
      if (op.id === data.operatorId) {
        return {
          ...op,
          totalProducedPieces: op.totalProducedPieces + data.quantityProduced,
        };
      }
      return op;
    }));

    // Update Project Progress & Output & Step completedQuantity (including nested subSteps / children) + persist immediately
    let projectBecameCompleted = false;
    setProjects(prev => {
      const nextProjects = prev.map(p => {
        if (p.id !== data.projectId) return p;
        const updateStepRec = (steps: ProjectStep[]): ProjectStep[] => {
          return steps.map(s => {
            if (s.id === data.stepId) {
              const currentDone = (s.completedQuantity || 0) + data.quantityProduced;
              const currentScrap = (s.scrapQuantity || 0) + data.quantityScrapped;
              const targetQty = s.outputQuantity || s.targetQuantity || p.targetQuantity || 1;
              const progress = Math.min(100, Math.round((currentDone / targetQty) * 100));
              const isCompleted = currentDone >= targetQty;
              return {
                ...s,
                completedQuantity: currentDone,
                scrapQuantity: currentScrap,
                progressPercent: progress,
                status: isCompleted ? 'Completed' : 'InProgress',
                completedDate: isCompleted ? (s.completedDate || data.date) : s.completedDate,
              };
            }
            const next: ProjectStep = { ...s };
            if (s.subSteps && s.subSteps.length > 0) {
              next.subSteps = updateStepRec(s.subSteps);
            }
            if (s.children && s.children.length > 0) {
              next.children = updateStepRec(s.children);
            }
            return next;
          });
        };

        const updatedSteps = rollupStepHierarchy(updateStepRec(p.steps), p.targetQuantity || 1, data.date);
        const { avgProgress, isAllDone } = computeAvgProjectProgress(updatedSteps, p.targetQuantity || 1);
        const newProduced = p.producedQuantity + data.quantityProduced;
        const newProjStatus = isAllDone ? 'Completed' : (avgProgress > 0 && p.status === 'Planning' ? 'Active' : p.status);
        if (isAllDone && p.status !== 'Completed') {
          projectBecameCompleted = true;
        }

        return {
          ...p,
          steps: updatedSteps,
          producedQuantity: newProduced,
          progressPercent: avgProgress,
          status: newProjStatus,
        };
      });
      pushStateToServer({ projects: nextProjects });
      return nextProjects;
    });

    if (projectBecameCompleted && targetProject) {
      sendSystemNotification({
        type: 'ProjectFinished',
        title: 'تکمیل کامل پروژه تولید',
        message: `تمامی مراحل پروژه «${targetProject.name}» (${targetProject.code}) تکمیل و پیشرفت به ۱۰۰٪ رسید.`,
        linkTab: 'projects',
        priority: 'normal',
        senderName: currentUser.fullName
      });
    }

    // Traceability for Produced Finished Good (ISO timestamp)
    if (data.quantityProduced > 0) {
      const finishedTrace: TraceabilityEvent = {
        id: makeUid('trc'),
        itemId: data.finishedItemId,
        timestamp: nowTs,
        eventType: 'ProductionOutput',
        sourceWarehouseId: data.sourceWarehouseId,
        targetWarehouseId: data.targetWarehouseId,
        projectId: data.projectId,
        operatorName: data.operatorName,
        quantity: data.quantityProduced,
        details: `ثبت تولید مستقیم اپراتور (${data.quantityProduced} عدد سالم / ${data.quantityScrapped} ضایعات)`,
        performedBy: currentUser.fullName,
      };
      setTraceabilityEvents(t => [finishedTrace, ...t]);
    }

    // Audit Log
    addAudit(
      'ثبت تولید اپراتور (کسر خودکار BOM)', 
      'ProductionLog', 
      newProdLog.id, 
      `تولید ${data.quantityProduced} عدد ${finishedItem.name} توسط ${data.operatorName}`
    );

    // Check Low Stock Thresholds after production deductions
    items.forEach(it => {
      const totQty = getTotalItemQuantity(it.id);
      if (totQty < it.minStock) {
        const exists = notifications.some(n => n.type === 'LowStock' && n.message.includes(it.name));
        if (!exists) {
          const notif: SystemNotification = {
            id: `notif-${Date.now()}-${Math.random()}`,
            type: 'LowStock',
            title: 'هشدار کسر موجودی زیر آستانه',
            message: `موجودی کل ${it.name} به ${totQty} ${it.unit} رسید (کمتر از حداقل ${it.minStock}).`,
            date: new Date().toLocaleString('fa-IR'),
            isRead: false,
            linkTab: 'inventory',
          };
          setNotifications(n => [notif, ...n]);
        }
      }
    });

    return {
      success: true,
      message: `تولید تعداد ${data.quantityProduced} عدد با موفقیت ثبت شد و کسر خودکار مواد اولیه بر اساس BOM انجام گرفت!`,
    };
  };

  // Notification management
  const markNotificationAsRead = (id: string) => {
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, isRead: true } : n));
  };

  const markAllNotificationsAsRead = () => {
    const userNotifIds = new Set(userNotifications.map(n => n.id));
    setNotifications(prev => prev.map(n => userNotifIds.has(n.id) ? { ...n, isRead: true } : n));
  };

  const clearNotification = (id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  };

  const clearAllUserNotifications = () => {
    const userNotifIds = new Set(userNotifications.map(n => n.id));
    setNotifications(prev => prev.filter(n => !userNotifIds.has(n.id)));
  };

  // Database Backup / Reset / Import
  const resetToInitialData = () => {
    void authFetch(getApiUrl('/api/reset-data'), { method: 'POST' }).catch(() => {});
    clearAuthToken();
    localStorage.clear();
    setItems([]);
    setItemGroups([]);
    setWarehouses([]);
    setContractors([]);
    setInventory([]);
    setBoms([]);
    setProjects([]);
    setOperators([]);
    setStockCountings([]);
    setStockInDocs([]);
    setStockOutDocs([]);
    setTransfers([]);
    setPurchaseRequests([]);
    setProductionLogs([]);
    setNotifications([]);
    setTraceabilityEvents([]);
    setAuditLogs([]);
    setUsers([]);
    setCurrentUser(GUEST_USER);
    setIsInstalled(false);
    setIsAuthenticated(false);
    isInitialServerSyncDoneRef.current = false;
  };

  const completeInstallation = async (
    compName: string,
    adminUser: string,
    adminPass: string,
    adminFullName?: string
  ): Promise<{ success: boolean; message?: string }> => {
    const cleanCompany = compName.trim();
    const cleanUsername = normalizeUsername(adminUser);
    const cleanFullName = (adminFullName || '').trim() || 'مدیر ارشد سیستم';

    try {
      const res = await fetch(getApiUrl('/api/setup/complete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: cleanCompany,
          adminUsername: cleanUsername,
          adminPassword: adminPass,
          adminFullName: cleanFullName,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.token || !json?.user) {
        return {
          success: false,
          message: json?.error || 'خطا در ثبت اطلاعات راه‌اندازی اولیه روی سرور مرکزی.',
        };
      }

      setAuthToken(json.token);
      setCompanyName(cleanCompany);
      localStorage.setItem(`${STORAGE_KEY}_is_installed`, 'true');

      if (json.data) {
        applyServerState(json.data, json.version || Date.now());
      } else {
        setUsers([json.user]);
      }
      isInitialServerSyncDoneRef.current = true;
      setCurrentUser(json.user);
      setIsInstalled(true);
      setIsAuthenticated(true);
      return { success: true };
    } catch {
      return {
        success: false,
        message: 'عدم امکان ارتباط با سرور مرکزی جهت تکمیل نصب اولیه.',
      };
    }
  };

  const triggerServerDownload = (url: string, fallbackName = 'anbarmeh-backup.sql.gz') => {
    void downloadWithAuth(url, fallbackName);
  };

  const exportDatabaseSQL = async (
    type: 'Manual' | 'Auto' = 'Manual',
    options?: { includeChats?: boolean; includeAttachments?: boolean; dialect?: 'postgresql' | 'sqlite' }
  ): Promise<{ success: boolean; fileName?: string; sizeKb?: number; error?: string }> => {
    const includeChats = options?.includeChats !== false;
    const includeAttachments = options?.includeAttachments === true;
    const dialect = options?.dialect === 'sqlite' ? 'sqlite' : 'postgresql';

    try {
      // 1. Create & persist official ultra-compact SQL (.sql.gz) backup on Central Server disk
      const res = await authFetch(getApiUrl('/api/backups/create'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          backupType: type,
          includeChats,
          includeAttachments,
          dialect,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.backup?.fileName) {
        return { success: false, error: data?.error || 'خطا در تولید فایل بکاپ SQL روی سرور مرکزی.' };
      }

      const fileName: string = data.backup.fileName;
      const sizeKb: number = Number(data.backup.sizeKb || 1);

      // 2. Download the exact compressed .sql.gz file from server (authenticated)
      if (type === 'Manual' || !isTauriRuntime()) {
        triggerServerDownload(getApiUrl(`/api/backups/download-file?fileName=${encodeURIComponent(fileName)}`), fileName);
      }

      // 3. Update local backup history & timestamp
      const nowStr =
        data.backup.timestamp ||
        new Date().toLocaleDateString('fa-IR') +
          ' ' +
          new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
      setLastBackupTimestamp(nowStr);
      localStorage.setItem(`${STORAGE_KEY}_lastBackupTime`, nowStr);

      const newHistoryItem = {
        id: data.backup.id || `bk-${Date.now()}`,
        timestamp: nowStr,
        fileName,
        sizeKb,
        type,
      };

      setBackupHistory((prev) => {
        const updated = [newHistoryItem, ...prev.filter((h) => h.fileName !== fileName)].slice(0, 50);
        localStorage.setItem(`${STORAGE_KEY}_backupHistory`, JSON.stringify(updated));
        return updated;
      });

      addAudit(
        type === 'Auto' ? 'پشتیبان‌گیری خودکار SQL' : 'پشتیبان‌گیری دستی SQL (.sql.gz)',
        'System',
        'SQL_GZ',
        `تهیه فایل پشتیبان کامل و فشرده SQL (${sizeKb} KB) در دیسک سرور - گفتگوها: ${includeChats ? 'بله' : 'خیر'}، پیوست‌ها: ${includeAttachments ? 'بله' : 'خیر'}`
      );

      return { success: true, fileName, sizeKb };
    } catch (err: any) {
      return { success: false, error: err?.message || 'خطا در برقراری ارتباط با سرور جهت تهیه بکاپ SQL.' };
    }
  };

  // Backward-compatible alias routed exclusively to official compressed SQL (.sql.gz)
  const exportDatabaseJSON = (
    type: 'Manual' | 'Auto' = 'Manual',
    options?: { includeChats?: boolean; includeAttachments?: boolean }
  ) => {
    void exportDatabaseSQL(type, options);
  };

  // Official SQL (.sql.gz / .sql) file restore via server binary upload
  const restoreDatabaseFromSqlFile = async (file: File): Promise<{ success: boolean; message: string }> => {
    try {
      const arrayBuf = await file.arrayBuffer();
      const res = await authFetch(
        getApiUrl(`/api/backups/restore-sql?fileName=${encodeURIComponent(file.name)}`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Backup-Filename': encodeURIComponent(file.name),
          },
          body: arrayBuf,
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.data) {
        return {
          success: false,
          message: json?.error || 'فایل انتخاب‌شده ساختار معتبر بکاپ SQL (.sql.gz / .sql) سامانه را ندارد.',
        };
      }

      const data = json.data;
      isRemoteUpdatingRef.current = true;
      if (Array.isArray(data.items)) setItems(data.items);
      if (Array.isArray(data.itemGroups)) setItemGroups(data.itemGroups);
      if (Array.isArray(data.warehouses)) setWarehouses(data.warehouses);
      if (Array.isArray(data.inventory)) setInventory(data.inventory);
      if (Array.isArray(data.boms)) setBoms(data.boms);
      if (Array.isArray(data.projects)) setProjects(data.projects);
      if (Array.isArray(data.operators)) setOperators(data.operators);
      if (Array.isArray(data.contractors)) setContractors(data.contractors);
      if (Array.isArray(data.contractorContracts)) setContractorContracts(data.contractorContracts);
      if (Array.isArray(data.contractorTransactions)) setContractorTransactions(data.contractorTransactions);
      if (Array.isArray(data.stockCountings)) setStockCountings(data.stockCountings);
      if (Array.isArray(data.stockInDocs)) setStockInDocs(data.stockInDocs);
      if (Array.isArray(data.stockOutDocs)) setStockOutDocs(data.stockOutDocs);
      if (Array.isArray(data.transfers)) setTransfers(data.transfers);
      if (Array.isArray(data.purchaseRequests)) setPurchaseRequests(data.purchaseRequests);
      if (Array.isArray(data.productionLogs)) setProductionLogs(data.productionLogs);
      if (Array.isArray(data.materialHandovers)) setMaterialHandovers(data.materialHandovers);
      if (Array.isArray(data.notifications)) setNotifications(data.notifications);
      if (Array.isArray(data.messages)) setMessages(data.messages);
      if (Array.isArray(data.channels)) setChannels(data.channels);
      if (Array.isArray(data.users) && data.users.length > 0) setUsers(data.users);
      if (data.companyName) setCompanyName(data.companyName);
      if (data.messengerConfig) setMessengerConfigState(data.messengerConfig);
      if (Array.isArray(data.traceabilityEvents)) setTraceabilityEvents(data.traceabilityEvents);
      if (Array.isArray(data.auditLogs)) setAuditLogs(data.auditLogs);
      if (Array.isArray(data.fiscalYears) && data.fiscalYears.length > 0) setFiscalYears(data.fiscalYears);
      if (Array.isArray(data.backupHistory)) setBackupHistory(data.backupHistory);

      if (json.version) {
        serverVersionRef.current = json.version;
        setServerVersion(json.version);
      }

      addAudit(
        'بازیابی کامل پایگاه داده از فایل SQL',
        'System',
        'SQL_RESTORE',
        `بازیابی کامل تمامی جداول از فایل «${file.name}» و همگام‌سازی سراسری`
      );

      setTimeout(() => {
        isRemoteUpdatingRef.current = false;
      }, 500);

      return {
        success: true,
        message: json.message || 'پایگاه داده با موفقیت کامل از فایل پشتیبان SQL بازیابی و همگام‌سازی شد.',
      };
    } catch (err: any) {
      isRemoteUpdatingRef.current = false;
      return {
        success: false,
        message: err?.message || 'خطا در ارسال و بازیابی فایل پشتیبان SQL.',
      };
    }
  };

  // Auto-backup interval scheduler timer (SQL .sql.gz)
  useEffect(() => {
    if (autoBackupIntervalHours <= 0) return;

    const intervalMs = autoBackupIntervalHours * 60 * 60 * 1000;
    const timer = setInterval(() => {
      void exportDatabaseSQL('Auto');
    }, intervalMs);

    return () => clearInterval(timer);
  }, [autoBackupIntervalHours]);

  const importDatabaseJSON = (jsonStr: string): boolean => {
    try {
      const parsed = JSON.parse(jsonStr);
      const data = parsed.data || parsed;
      if (data && typeof data === 'object' && (data.items !== undefined || data.warehouses !== undefined || data.inventory !== undefined || data.users !== undefined)) {
        isRemoteUpdatingRef.current = true;
        if (Array.isArray(data.items)) setItems(data.items);
        if (Array.isArray(data.itemGroups)) setItemGroups(data.itemGroups);
        if (Array.isArray(data.warehouses)) setWarehouses(data.warehouses);
        if (Array.isArray(data.inventory)) setInventory(data.inventory);
        if (Array.isArray(data.boms)) setBoms(data.boms);
        if (Array.isArray(data.projects)) setProjects(data.projects);
        if (Array.isArray(data.operators)) setOperators(data.operators);
        if (Array.isArray(data.contractors)) setContractors(data.contractors);
        if (Array.isArray(data.contractorContracts)) setContractorContracts(data.contractorContracts);
        if (Array.isArray(data.contractorTransactions)) setContractorTransactions(data.contractorTransactions);
        if (Array.isArray(data.stockCountings)) setStockCountings(data.stockCountings);
        if (Array.isArray(data.stockInDocs)) setStockInDocs(data.stockInDocs);
        if (Array.isArray(data.stockOutDocs)) setStockOutDocs(data.stockOutDocs);
        if (Array.isArray(data.transfers)) setTransfers(data.transfers);
        if (Array.isArray(data.purchaseRequests)) setPurchaseRequests(data.purchaseRequests);
        if (Array.isArray(data.productionLogs)) setProductionLogs(data.productionLogs);
        if (Array.isArray(data.materialHandovers)) setMaterialHandovers(data.materialHandovers);
        if (Array.isArray(data.notifications)) setNotifications(data.notifications);
        if (Array.isArray(data.messages)) setMessages(data.messages);
        if (Array.isArray(data.channels)) setChannels(data.channels);
        if (Array.isArray(data.users) && data.users.length > 0) setUsers(data.users);
        if (data.companyName) setCompanyName(data.companyName);
        if (data.messengerConfig) setMessengerConfigState(data.messengerConfig);
        if (Array.isArray(data.traceabilityEvents)) setTraceabilityEvents(data.traceabilityEvents);
        if (Array.isArray(data.auditLogs)) setAuditLogs(data.auditLogs);
        if (Array.isArray(data.fiscalYears) && data.fiscalYears.length > 0) setFiscalYears(data.fiscalYears);
        addAudit('بازیابی داده‌ها از فایل پشتیبان', 'System', 'JSON', 'بارگذاری کامل داده‌ها، کاربران، گفتگوها و ساختار انبار از فایل پشتیبان');

        // Push imported backup to Central Server (PostgreSQL / SQLite)
        authFetch(getApiUrl('/api/import-data'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data })
        })
          .then(r => r.json())
          .then(res => {
            if (res?.version) {
              serverVersionRef.current = res.version;
              setServerVersion(res.version);
            }
          })
          .catch(() => {})
          .finally(() => {
            setTimeout(() => {
              isRemoteUpdatingRef.current = false;
            }, 400);
          });

        return true;
      }
      return false;
    } catch {
      isRemoteUpdatingRef.current = false;
      return false;
    }
  };

  const updateMessengerConfig = async (updated: Partial<MessengerBackupConfig>): Promise<boolean> => {
    const merged: MessengerBackupConfig = {
      ...messengerConfig,
      ...updated,
      telegram: {
        ...messengerConfig.telegram,
        ...(updated.telegram || {}),
      },
      bale: {
        ...messengerConfig.bale,
        ...(updated.bale || {}),
      },
    };
    setMessengerConfigState(merged);
    localStorage.setItem(`${STORAGE_KEY}_messengerConfig`, JSON.stringify(merged));

    try {
      const res = await authFetch(getApiUrl('/api/messenger/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(merged),
      });
      return res.ok;
    } catch {
      return false;
    }
  };

  const sendBackupToMessengers = async (target: 'all' | 'telegram' | 'bale' = 'all'): Promise<{ success: boolean; results?: any; error?: string }> => {
    setIsSendingMessengerBackup(true);
    try {
      const res = await authFetch(getApiUrl('/api/messenger/send-backup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      });
      const data = await res.json();
      if (res.ok && data.results) {
        if (data.results.telegram || data.results.bale) {
          setMessengerConfigState(prev => ({
            ...prev,
            ...(data.results.telegram ? {
              lastSentTelegramTimestamp: data.results.telegram.success ? new Date().toISOString() : prev.lastSentTelegramTimestamp,
              lastTelegramStatus: {
                success: data.results.telegram.success,
                time: data.results.telegram.timestamp,
                message: data.results.telegram.message,
              }
            } : {}),
            ...(data.results.bale ? {
              lastSentBaleTimestamp: data.results.bale.success ? new Date().toISOString() : prev.lastSentBaleTimestamp,
              lastBaleStatus: {
                success: data.results.bale.success,
                time: data.results.bale.timestamp,
                message: data.results.bale.message,
              }
            } : {}),
          }));
        }
        return { success: data.success, results: data.results };
      }
      return { success: false, error: data.error || 'خطا در ارسال بکاپ به پیام‌رسان‌ها' };
    } catch (err: any) {
      return { success: false, error: err.message || 'عدم اتصال به سرور جهت ارسال پیام' };
    } finally {
      setIsSendingMessengerBackup(false);
    }
  };

  const testMessengerBot = async (
    platform: 'telegram' | 'bale', 
    botToken?: string, 
    chatId?: string,
    options?: { proxyUrl?: string; apiBaseUrl?: string }
  ): Promise<{ success: boolean; message: string }> => {
    try {
      const res = await authFetch(getApiUrl('/api/messenger/test'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          platform, 
          botToken, 
          chatId,
          proxyUrl: options?.proxyUrl,
          apiBaseUrl: options?.apiBaseUrl,
        }),
      });
      const data = await res.json();
      return { success: data.success, message: data.message || data.error || 'خطا در دریافت پاسخ' };
    } catch (err: any) {
      return { success: false, message: `خطا در ارتباط با سرور: ${err.message}` };
    }
  };

  return (
    <AppContext.Provider value={{
      currentUser, setCurrentUser, users,
      isAuthenticated, login, logout, addUser, updateUser, deleteUser,
      changePassword, adminResetPassword,
      hasTabPermission, hasActionPermission,
      activeTab, setActiveTab,
      items, itemGroups, warehouses, contractors, contractorContracts, contractorTransactions, inventory, boms, projects, operators, stockCountings,
      stockInDocs, stockOutDocs, transfers, purchaseRequests,
      productionLogs, materialHandovers, notifications: userNotifications, messages, channels,
      traceabilityEvents, auditLogs, fiscalYears,
      sendChatMessage, deleteChatMessage, toggleMessageReaction, markChatAsRead, unreadMessagesCount,
      sendSystemNotification, browserNotificationPermission, requestNotificationPermission,
      soundEnabled, setSoundEnabled, testBrowserNotification, testIncomingMessageAlert, unreadCount,
      incomingChatAlert, dismissIncomingChatAlert, openChatWithUser, activeChatRecipientId, setActiveChatRecipientId,
      addMaterialHandover, deleteMaterialHandover, handoverStepMaterials, recordStepOutputReceipt, calculateProjectProgressSummary,
      addItem, updateItem, deleteItem, deleteItemsBatch,
      addItemGroup, updateItemGroup, deleteItemGroup, restoreDefaultItemGroups,
      addWarehouse, updateWarehouse, deleteWarehouse,
      addContractor, updateContractor, deleteContractor,
      addContractorContract, updateContractorContract, deleteContractorContract,
      addContractorTransaction, updateContractorTransaction, deleteContractorTransaction,
      getContractorFinancialSummary,
      addBOM, updateBOM, deleteBOM, deleteBOMComponentItem, addBOMComponentItem, updateBOMComponentItem,
      importItemsBatch, importInitialStockBatch, importBOMsBatch, applySmartStageTargetsToProject,
      addProject, updateProject, deleteProject, duplicateProject, updateProjectStep, updateProjectStepDetails, addProjectSubStep, deleteProjectStep,
      createStockCountingSession, updateStockCountItem, updateStockCountingSession, deleteStockCountingSession, applyStockCountingAdjustments,
      createFiscalYear, closeFiscalYearAndRollover,
      createStockInDoc, updateStockInDoc, deleteStockInDoc,
      createStockOutDoc, updateStockOutDoc, deleteStockOutDoc,
      createTransfer, updateTransfer, updateTransferStatus, dispatchTransfer, receiveTransfer, rejectTransfer, deleteTransfer,
      createPurchaseRequest, updatePurchaseRequest, updatePurchaseRequestStatus, deletePurchaseRequest,
      updateProductionLog, deleteProductionLog,
      addOperator, updateOperator, deleteOperator,
      registerProduction,
      getItemQuantityInWarehouse, getTotalItemQuantity,
      markNotificationAsRead, markAllNotificationsAsRead, clearNotification, clearAllUserNotifications,
      resetToInitialData, exportDatabaseSQL, restoreDatabaseFromSqlFile, exportDatabaseJSON, importDatabaseJSON,
      language, setLanguage, t,
      autoBackupIntervalHours, setAutoBackupIntervalHours,
      lastBackupTimestamp, backupHistory,
      searchQuery, setSearchQuery, isScannerOpen, setIsScannerOpen,
      isMobileMenuOpen, setIsMobileMenuOpen,
      isInstalled, setIsInstalled,
      isNodeAuthorized, isCheckingLicense, refreshLicenseAuthorization,
      companyName, setCompanyName,
      completeInstallation,
      serverSyncStatus, isRealtimeLive, lastSyncTime, serverVersion, serverInfo,
      serverUrl, setServerUrl, getApiUrl, testServerConnection,
      forceSyncWithServer, resetServerDatabase,
      resetToEmptyDatabase, loadDemoData, resetToSetupWizard,
      messengerConfig, updateMessengerConfig, sendBackupToMessengers, testMessengerBot, isSendingMessengerBackup,
      liteMode, setLiteMode
    }}>
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
