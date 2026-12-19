import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChangeEvent, CSSProperties, FormEvent, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './utils/supabase';
import './App.css';

type UserSettings = {
  theme: 'dark' | 'midnight' | 'light';
  accent_color: 'violet' | 'blue' | 'green' | 'pink' | 'orange' | 'gray';
  message_font_size: number;
  message_radius: number;
  show_online_status: boolean;
  notifications_enabled: boolean;
  notification_sound_enabled: boolean;
  new_year_effects_enabled: boolean;
};

const DEFAULT_USER_SETTINGS: UserSettings = {
  theme: 'dark',
  accent_color: 'violet',
  message_font_size: 13,
  message_radius: 17,
  show_online_status: false,
  notifications_enabled: true,
  notification_sound_enabled: true,
  new_year_effects_enabled: true,
};

const WINTER_SNOWFLAKES = Array.from({ length: 34 }, (_, index) => ({
  id: index,
  left: (index * 29 + 5) % 100,
  duration: 11 + ((index * 7) % 11),
  delay: -((index * 13) % 28),
  size: 9 + ((index * 5) % 9),
  drift: (index % 2 === 0 ? 1 : -1) * (10 + ((index * 11) % 34)),
}));

const WINTER_GARLAND_BULBS = [
  '#ff6c75', '#ffd166', '#75d9a7', '#75baff', '#d89aff',
  '#ffd166', '#ff6c75', '#75d9a7', '#75baff', '#d89aff',
  '#ffd166', '#ff6c75', '#75d9a7', '#75baff', '#d89aff',
];

const THEME_OPTIONS: Array<{ value: UserSettings['theme']; label: string; note: string }> = [
  { value: 'dark', label: 'тёмная', note: 'глубокий графит' },
  { value: 'midnight', label: 'полночь', note: 'почти чёрная' },
  { value: 'light', label: 'светлая', note: 'мягкая светлая' },
];

const ACCENT_OPTIONS: Array<{ value: UserSettings['accent_color']; label: string; color: string }> = [
  { value: 'violet', label: 'фиолетовый', color: '#a855f7' },
  { value: 'blue', label: 'синий', color: '#3989ef' },
  { value: 'green', label: 'зелёный', color: '#20a77a' },
  { value: 'pink', label: 'розовый', color: '#db579d' },
  { value: 'orange', label: 'оранжевый', color: '#d88438' },
  { value: 'gray', label: 'серый', color: '#8794a8' },
];

type Profile = {
  id: string;
  username: string;
  display_name: string;
  bio: string;
  avatar_url: string | null;
};

type Message = {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  message_type: string;
  created_at: string;
  deleted_at: string | null;
  media_path?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
  duration_seconds?: number | null;
};

type Membership = {
  conversation_id: string;
  user_id: string;
};

type Conversation = {
  id: string;
  kind: string;
  created_at: string;
};

type Chat = {
  id: string;
  created_at: string;
  partner: Profile;
  lastMessage: Message | null;
};

type PinnedMessage = Message & { pinned_at: string };

type ChatWallpaper = {
  owner_id: string;
  partner_id: string;
  wallpaper_path: string | null;
  wallpaper_type: 'default' | 'image';
  wallpaper_dim: number;
  wallpaper_blur: number;
  imageUrl?: string | null;
};


type MessageReceiptState = 'sent' | 'delivered' | 'read';
type MessageReceiptSummary = {
  status: MessageReceiptState;
  deliveredCount: number;
  readCount: number;
  recipientCount: number;
};

type ReceiptMessage = { id: string; sender_id: string };

async function markMessagesReceived(
  conversationId: string,
  messageIds: string[],
  markRead: boolean,
) {
  if (!messageIds.length) return;
  // Keep each RPC payload within the server-side 100-message safety limit.
  for (let offset = 0; offset < messageIds.length; offset += 100) {
    const batch = messageIds.slice(offset, offset + 100);
    const { error } = await supabase.rpc('rhythm_mark_messages_received', {
      p_conversation_id: conversationId,
      p_message_ids: batch,
      p_mark_read: markRead,
    });
    if (error) {
      // Receipt support is optional until its SQL migration has been applied.
      console.warn('Rhythm message receipt update failed:', error.message);
      return;
    }
  }
}

async function fetchMessageReceiptSummaries(
  conversationId: string,
  messages: ReceiptMessage[],
  userId: string,
): Promise<Record<string, MessageReceiptSummary>> {
  const ownMessages = messages.filter((message) => message.sender_id === userId);
  if (!ownMessages.length) return {};

  const messageIds = ownMessages.map((message) => message.id);
  const [{ data: memberRows, error: memberError }, { data: receiptRows, error: receiptError }] = await Promise.all([
    supabase.from('conversation_members').select('user_id').eq('conversation_id', conversationId),
    supabase.from('message_receipts')
      .select('message_id, user_id, delivered_at, read_at')
      .eq('conversation_id', conversationId)
      .in('message_id', messageIds),
  ]);

  if (memberError) throw memberError;
  if (receiptError) throw receiptError;

  const recipientIds = (memberRows ?? [])
    .map((member) => member.user_id as string)
    .filter((memberId) => memberId !== userId);
  const recipientSet = new Set(recipientIds);
  const byMessage = new Map<string, Array<{ user_id: string; delivered_at: string | null; read_at: string | null }>>();

  for (const receipt of receiptRows ?? []) {
    if (!recipientSet.has(receipt.user_id as string)) continue;
    const list = byMessage.get(receipt.message_id as string) ?? [];
    list.push({
      user_id: receipt.user_id as string,
      delivered_at: (receipt.delivered_at as string | null) ?? null,
      read_at: (receipt.read_at as string | null) ?? null,
    });
    byMessage.set(receipt.message_id as string, list);
  }

  const summaries: Record<string, MessageReceiptSummary> = {};
  for (const message of ownMessages) {
    const receipts = byMessage.get(message.id) ?? [];
    const deliveredCount = receipts.filter((receipt) => Boolean(receipt.delivered_at)).length;
    const readCount = receipts.filter((receipt) => Boolean(receipt.read_at)).length;
    const recipientCount = recipientIds.length;
    const status: MessageReceiptState = recipientCount > 0 && readCount >= recipientCount
      ? 'read'
      : deliveredCount > 0
        ? 'delivered'
        : 'sent';
    summaries[message.id] = { status, deliveredCount, readCount, recipientCount };
  }
  return summaries;
}

function MessageReceipt({ summary }: { summary?: MessageReceiptSummary }) {
  const status = summary?.status ?? 'sent';
  const title = status === 'read'
    ? summary && summary.recipientCount > 1
      ? `прочитали ${summary.readCount} из ${summary.recipientCount} участников`
      : 'доставлено и прочитано'
    : status === 'delivered'
      ? summary && summary.recipientCount > 1
        ? `доставлено ${summary.deliveredCount} из ${summary.recipientCount} участников, ещё не все прочитали`
        : 'доставлено, но не прочитано'
      : 'отправлено, но пока не доставлено';
  return (
    <span className={`message-receipt is-${status}`} title={title} aria-label={title}>
      {status === 'sent' ? '✓' : '✓✓'}
    </span>
  );
}

type MessageActionSurfaceProps = {
  children: ReactNode;
  isPinned: boolean;
  busy?: boolean;
  canDelete: boolean;
  className?: string;
  onTogglePin: () => void;
  onDelete: () => void;
};

function MessageActionSurface({
  children,
  isPinned,
  busy = false,
  canDelete,
  className = '',
  onTogglePin,
  onDelete,
}: MessageActionSurfaceProps) {
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const clearOpenTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const closeMenu = useCallback(() => {
    clearOpenTimer();
    setOpen(false);
    setMenuPosition(null);
  }, [clearOpenTimer]);

  // Place the menu relative to the actual message, never at a stale pointer
  // coordinate or against an ancestor that may be clipped by the chat scroller.
  const openAnchored = useCallback(() => {
    clearOpenTimer();
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return;

    const menuWidth = 184;
    const menuHeight = canDelete ? 96 : 48;
    const centered = className.split(/\s+/).includes('centered');
    const mine = className.split(/\s+/).includes('mine');
    let left = centered
      ? rect.left + (rect.width - menuWidth) / 2
      : mine
        ? rect.right - menuWidth
        : rect.left;
    let top = rect.bottom + 8;

    if (top + menuHeight > window.innerHeight - 8) {
      top = rect.top - menuHeight - 8;
    }
    left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - menuHeight - 8));

    setMenuPosition({ left, top });
    setOpen(true);
  }, [canDelete, className, clearOpenTimer]);

  const scheduleHoverOpen = useCallback(() => {
    clearOpenTimer();
    timerRef.current = setTimeout(openAnchored, 3000);
  }, [clearOpenTimer, openAnchored]);

  const scheduleLongPress = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return;
    clearOpenTimer();
    timerRef.current = setTimeout(openAnchored, 3000);
  }, [clearOpenTimer, openAnchored]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (surfaceRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      closeMenu();
    };
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open, closeMenu]);

  useEffect(() => () => clearOpenTimer(), [clearOpenTimer]);

  return (
    <div
      ref={surfaceRef}
      className={`message-action-surface ${className}`.trim()}
      onMouseEnter={scheduleHoverOpen}
      onMouseLeave={clearOpenTimer}
      onPointerDown={scheduleLongPress}
      onPointerMove={(event) => { if (event.pointerType === 'touch') clearOpenTimer(); }}
      onPointerUp={clearOpenTimer}
      onPointerCancel={clearOpenTimer}
      onContextMenu={(event) => {
        event.preventDefault();
        if (window.matchMedia('(pointer: fine)').matches) openAnchored();
      }}
    >
      {children}
      {open && menuPosition && createPortal(
        <div
          ref={menuRef}
          className="message-action-menu is-pointer-menu"
          role="menu"
          aria-label="действия с сообщением"
          style={{
            position: 'fixed',
            left: menuPosition.left,
            top: menuPosition.top,
            right: 'auto',
            bottom: 'auto',
            zIndex: 10060,
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button type="button" role="menuitem" disabled={busy} onClick={() => { closeMenu(); onTogglePin(); }}>
            <span>{isPinned ? '⌁' : '⌖'}</span>{isPinned ? 'открепить' : 'закрепить'}
          </button>
          {canDelete && (
            <button type="button" role="menuitem" className="danger" disabled={busy} onClick={() => { closeMenu(); onDelete(); }}>
              <span>⌫</span>удалить
            </button>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

function GiftMessageCard({
  content,
  mine,
  onOpen,
}: {
  content: string;
  mine: boolean;
  onOpen: () => void;
}) {
  const firstLine = content.split('\n')[0] ?? content;
  const summary = firstLine.replace(/^🎁\s*(?:NFT-)?подарок:\s*/i, '').trim();
  const note = content.split('\n').slice(1).join('\n').trim();
  return (
    <button type="button" className="gift-chat-card" onClick={onOpen}>
      <span className="gift-chat-card-art" aria-hidden="true">🎁</span>
      <span className="gift-chat-card-copy">
        <strong>{mine ? 'ты отправил подарок' : 'тебе отправили подарок'}</strong>
        <span>{summary || 'подарок Rhythm'}</span>
        {note && <small>{note}</small>}
        <em>нажми, чтобы посмотреть</em>
      </span>
      <span className="gift-chat-card-arrow" aria-hidden="true">↗</span>
    </button>
  );
}

function giftUpgradeCost(gift: ReceivedGift) {
  return Math.max(1, Math.ceil(gift.gift_price * 0.5 * gift.level));
}

 type AdminTarget = Profile & { role: string; is_banned: boolean; ban_reason?: string | null };
type GiftCatalogItem = {
  id: string;
  name: string;
  icon: string;
  price: number;
  is_nft: boolean;
  rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
  is_limited: boolean;
  max_supply: number | null;
  issued_count: number;
  max_level: number;
  upgradeable: boolean;
};
type ReceivedGift = {
  gift_id: string;
  gift_name: string;
  gift_icon: string;
  gift_price: number;
  message: string;
  sender_username: string;
  created_at: string;
  level: number;
  serial_number: number | null;
  is_nft: boolean;
  rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
  upgradeable: boolean;
  max_level: number;
  is_limited: boolean;
};
type GiftMessagePreview = { content: string; sender: string; createdAt: string; mine: boolean };
type GiftRecipientTarget = { id: string; username: string; isSelf: boolean };

type ChatFilter = 'all' | 'personal' | 'groups' | 'channels';

type DeviceInfo = {
  device_id: string;
  device_name: string;
  platform: string;
  first_seen_at: string;
  last_seen_at: string;
  is_trusted: boolean;
  is_current: boolean;
};

type StoryEntry = {
  id: string;
  user_id: string;
  media_type: 'image' | 'video';
  media_path: string;
  caption: string;
  duration_seconds: number | null;
  duration_hours: 24 | 48;
  created_at: string;
  expires_at: string;
  author: Profile;
  mediaUrl: string | null;
};

type Page = 'chats' | 'search' | 'profile' | 'settings' | 'community';
type AuthMode = 'login' | 'register';
type CommunityTarget = {
  section: 'groups' | 'channels';
  groupId?: string | null;
  channelId?: string | null;
};

function displayName(profile?: Profile | null) {
  if (!profile) return 'пользователь';
  if (profile.display_name && profile.display_name !== 'user') {
    return profile.display_name;
  }
  return profile.username || 'пользователь';
}

function initials(profile?: Profile | null) {
  return displayName(profile).slice(0, 1).toUpperCase();
}

function formatTime(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatLastSeen(value?: string | null) {
  if (!value) return 'не в сети';
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return 'не в сети';
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return 'был(а) только что';
  if (elapsed < 60 * 60_000) return `был(а) ${Math.floor(elapsed / 60_000)} мин. назад`;

  const seen = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (left: Date, right: Date) =>
    left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
  if (sameDay(seen, today)) return `был(а) сегодня в ${formatTime(value)}`;
  if (sameDay(seen, yesterday)) return `был(а) вчера в ${formatTime(value)}`;
  return `был(а) ${seen.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })} в ${formatTime(value)}`;
}

function avatarSource(value?: string | null) {
  if (!value) return undefined;
  if (/^https?:\/\//i.test(value)) return value;
  return supabase.storage.from('avatars').getPublicUrl(value).data.publicUrl;
}

function avatarObjectPath(value?: string | null) {
  if (!value) return null;
  const publicMarker = '/storage/v1/object/public/avatars/';
  const signedMarker = '/storage/v1/object/sign/avatars/';
  const marker = value.includes(publicMarker)
    ? publicMarker
    : value.includes(signedMarker)
      ? signedMarker
      : null;

  if (marker) {
    const start = value.indexOf(marker) + marker.length;
    return decodeURIComponent(value.slice(start).split('?')[0]);
  }

  return /^https?:\/\//i.test(value) ? null : value;
}

async function makeSquareAvatar(file: File, zoom: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const cropSize = Math.min(bitmap.width, bitmap.height) / zoom;
  const sourceX = (bitmap.width - cropSize) / 2;
  const sourceY = (bitmap.height - cropSize) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;

  const context = canvas.getContext('2d');
  if (!context) {
    bitmap.close();
    throw new Error('не удалось подготовить изображение');
  }

  context.drawImage(
    bitmap,
    sourceX,
    sourceY,
    cropSize,
    cropSize,
    0,
    0,
    512,
    512,
  );
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('не удалось обработать изображение'));
      },
      'image/webp',
      0.9,
    );
  });
}

function getPersistentDeviceKey(ref: { current: string | null }) {
  if (ref.current) return ref.current;
  const storageName = 'rhythm-device-key-v1';
  let key = '';
  try {
    key = localStorage.getItem(storageName) || '';
    if (!key) {
      key = crypto.randomUUID();
      localStorage.setItem(storageName, key);
    }
  } catch {
    key = crypto.randomUUID();
  }
  ref.current = key;
  return key;
}

function getDeviceDescriptor() {
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const platform = /android/i.test(userAgent) ? 'android'
    : /iphone|ipad|ipod/i.test(userAgent) ? 'ios'
      : /windows/i.test(userAgent) ? 'windows'
        : /macintosh|mac os/i.test(userAgent) ? 'macos'
          : /linux/i.test(userAgent) ? 'linux' : 'browser';
  const browser = /edg\//i.test(userAgent) ? 'edge'
    : /opr\//i.test(userAgent) ? 'opera'
      : /samsungbrowser/i.test(userAgent) ? 'samsung internet'
        : /firefox\//i.test(userAgent) ? 'firefox'
          : /chrome\//i.test(userAgent) ? 'chrome'
            : /safari\//i.test(userAgent) ? 'safari' : 'browser';
  return { device_name: `${platform} · ${browser}`, platform };
}

function Avatar({
  profile,
  large = false,
  online = false,
}: {
  profile?: Profile | null;
  large?: boolean;
  online?: boolean;
}) {
  const src = avatarSource(profile?.avatar_url);

  return (
    <span className={`avatar-shell ${large ? 'avatar-shell-large' : ''}`}>
      {src ? (
        <img
          className={`avatar ${large ? 'avatar-large' : ''}`}
          src={src}
          alt={displayName(profile)}
        />
      ) : (
        <span className={`avatar avatar-fallback ${large ? 'avatar-large' : ''}`}>
          {initials(profile)}
        </span>
      )}
      {online && <span className="avatar-online-indicator" aria-label="в сети" title="в сети" />}
    </span>
  );
}

export default function App() {
  // Authentication
  const [session, setSession] = useState<Session | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authUsername, setAuthUsername] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMessage, setAuthMessage] = useState('');

  // Every new browser/device must prove access to the account email before app data is unlocked.
  const [deviceReady, setDeviceReady] = useState(false);
  const [deviceChecking, setDeviceChecking] = useState(false);
  const [deviceChallengeRequired, setDeviceChallengeRequired] = useState(false);
  const [deviceBanned, setDeviceBanned] = useState(false);
  const [deviceCode, setDeviceCode] = useState('');
  const [deviceCloudPasswordRequired, setDeviceCloudPasswordRequired] = useState(false);
  const [deviceCloudPassword, setDeviceCloudPassword] = useState('');
  const [deviceMessage, setDeviceMessage] = useState('');
  const [deviceIsTrusted, setDeviceIsTrusted] = useState(false);
  const [deviceTrustedAt, setDeviceTrustedAt] = useState<string | null>(null);
  const [deviceList, setDeviceList] = useState<DeviceInfo[]>([]);
  const [deviceListBusy, setDeviceListBusy] = useState(false);
  const deviceKeyRef = useRef<string | null>(null);

  // Account profile
  const [myProfile, setMyProfile] = useState<Profile | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editBio, setEditBio] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');
  const [userSettings, setUserSettings] = useState<UserSettings>(DEFAULT_USER_SETTINGS);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const settingsQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [cloudPasswordEnabled, setCloudPasswordEnabled] = useState(false);
  const [cloudPassword, setCloudPassword] = useState('');
  const [cloudPasswordConfirm, setCloudPasswordConfirm] = useState('');
  const [cloudPasswordCurrent, setCloudPasswordCurrent] = useState('');
  const [cloudPasswordBusy, setCloudPasswordBusy] = useState(false);
  const [cloudPasswordStatusLoading, setCloudPasswordStatusLoading] = useState(false);
  const [cloudPasswordStatusLoaded, setCloudPasswordStatusLoaded] = useState(false);
  const [cloudPasswordStatusMessage, setCloudPasswordStatusMessage] = useState('');

  // Avatar editor
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarZoom, setAvatarZoom] = useState(1);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Chats and messages
  const [chats, setChats] = useState<Chat[]>([]);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messageReceiptStatuses, setMessageReceiptStatuses] = useState<Record<string, MessageReceiptSummary>>({});
  const [typingConversations, setTypingConversations] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState('');
  const [sendBusy, setSendBusy] = useState(false);
  const typingChannelsRef = useRef<Map<string, any>>(new Map());
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const typingExpiryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const typingLastSentRef = useRef<Map<string, number>>(new Map());
  const messagesRef = useRef<Message[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [onlineUserIds, setOnlineUserIds] = useState<string[]>([]);
  const [lastSeenByUser, setLastSeenByUser] = useState<Record<string, string>>({});
  const [, setNotificationPermission] = useState<string>(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );
  const [notificationSoundEnabled, setNotificationSoundEnabled] = useState(true);
  const notificationAudioContextRef = useRef<AudioContext | null>(null);

  // Per-contact wallpapers. These settings belong to this account and this partner only.
  const [chatWallpaper, setChatWallpaper] = useState<ChatWallpaper | null>(null);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const wallpaperInputRef = useRef<HTMLInputElement>(null);

  // Platform roles are read from the protected user_roles table.
  const [myRole, setMyRole] = useState('user');
  const [adminLookupInput, setAdminLookupInput] = useState('');
  const [adminTarget, setAdminTarget] = useState<AdminTarget | null>(null);
  const [adminTargetRole, setAdminTargetRole] = useState('user');
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminStarGrant, setAdminStarGrant] = useState('1000');
  const [starBalance, setStarBalance] = useState(0);
  const [giftCatalog, setGiftCatalog] = useState<GiftCatalogItem[]>([]);
  const [receivedGifts, setReceivedGifts] = useState<ReceivedGift[]>([]);
  const [giftPickerOpen, setGiftPickerOpen] = useState(false);
  const [giftRecipientTarget, setGiftRecipientTarget] = useState<GiftRecipientTarget | null>(null);
  const [giftMessage, setGiftMessage] = useState('');
  const [giftBusy, setGiftBusy] = useState(false);
  const [giftUpgradeBusyId, setGiftUpgradeBusyId] = useState<string | null>(null);
  const [giftMessagePreview, setGiftMessagePreview] = useState<GiftMessagePreview | null>(null);
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);

  // Search
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<Profile[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const searchRequestRef = useRef(0);
  const [viewedProfile, setViewedProfile] = useState<Profile | null>(null);
  const [viewedProfileGifts, setViewedProfileGifts] = useState<ReceivedGift[]>([]);
  const [viewedProfileGiftsLoading, setViewedProfileGiftsLoading] = useState(false);
  const [viewedProfileGiftsError, setViewedProfileGiftsError] = useState('');

  // Navigation and notices
  const [activePage, setActivePage] = useState<Page>('chats');
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [pinnedMessages, setPinnedMessages] = useState<PinnedMessage[]>([]);
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);
  const [messageDeleteBusyId, setMessageDeleteBusyId] = useState<string | null>(null);
  const [sidebarGroups, setSidebarGroups] = useState<GroupSummary[]>([]);
  const [sidebarChannels, setSidebarChannels] = useState<ChannelSummary[]>([]);
  const [showAddChatMenu, setShowAddChatMenu] = useState(false);
  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const [showChatActionsMenu, setShowChatActionsMenu] = useState(false);
  const [showPinnedMessagesInMenu, setShowPinnedMessagesInMenu] = useState(false);
  const [communityTarget, setCommunityTarget] = useState<CommunityTarget>({ section: 'groups' });

  // Personal blocks (never a platform-wide ban).
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>([]);
  const [blockedProfiles, setBlockedProfiles] = useState<Profile[]>([]);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [chatActionBusy, setChatActionBusy] = useState(false);

  // Stories with an individually selected 24h or 48h lifetime.
  const [storyItems, setStoryItems] = useState<StoryEntry[]>([]);
  const [storyComposerOpen, setStoryComposerOpen] = useState(false);
  const [storyFile, setStoryFile] = useState<File | null>(null);
  const [storyCaption, setStoryCaption] = useState('');
  const [storyDurationHours, setStoryDurationHours] = useState<24 | 48>(24);
  const [storyBusy, setStoryBusy] = useState(false);
  const [storyViewer, setStoryViewer] = useState<StoryEntry | null>(null);
  const storyFileRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const selectedChat =
    chats.find((chat) => chat.id === selectedChatId) ?? null;
  useEffect(() => {
    setShowChatActionsMenu(false);
    setShowPinnedMessagesInMenu(false);
  }, [selectedChatId, activePage]);
  const directChatIdsKey = chats.map((chat) => chat.id).join('|');
  const selectedChatBlocked = Boolean(
    selectedChat && blockedUserIds.includes(selectedChat.partner.id),
  );
  messagesRef.current = messages;

  async function enableNotifications() {
    if (typeof Notification === 'undefined') {
      setNotificationPermission('unsupported');
      setNotice('этот браузер не поддерживает системные уведомления');
      return;
    }
    const permission = Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioContextClass) {
      try {
        if (!notificationAudioContextRef.current) notificationAudioContextRef.current = new AudioContextClass();
        await notificationAudioContextRef.current.resume();
      } catch (error) {
        console.warn('audio context unlock:', error);
      }
    }
    setNotificationPermission(permission);
    if (permission === 'granted') setNotice('системные уведомления включены');
    else setNotice('разреши уведомления для rhythm в настройках браузера');
  }

  function playIncomingMessageSound() {
    if (!notificationSoundEnabled || typeof window === 'undefined') return;
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      const context = notificationAudioContextRef.current ?? new AudioContextClass();
      notificationAudioContextRef.current = context;
      if (context.state === 'suspended') void context.resume();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(740, context.currentTime);
      oscillator.frequency.setValueAtTime(560, context.currentTime + 0.09);
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.22);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.23);
    } catch (error) {
      console.warn('notification sound:', error);
    }
  }

  // Release temporary preview URLs when the preview changes or the component unmounts.
  useEffect(() => {
    if (!avatarPreview) return;
    return () => URL.revokeObjectURL(avatarPreview);
  }, [avatarPreview]);

  // Restore the saved authentication session.
  useEffect(() => {
    let active = true;

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setAuthMessage(error.message);
      setSession(data.session);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  // Verify this browser session before loading any private app data.
  useEffect(() => {
    if (!session) {
      setDeviceReady(false);
      setDeviceChecking(false);
      setDeviceChallengeRequired(false);
      setDeviceBanned(false);
      setDeviceCode('');
      setDeviceCloudPasswordRequired(false);
      setDeviceCloudPassword('');
      setDeviceMessage('');
      setDeviceIsTrusted(false);
      setDeviceTrustedAt(null);
      setDeviceList([]);
      return;
    }
    let active = true;
    setDeviceReady(false);
    setDeviceChecking(true);
    setDeviceChallengeRequired(false);
    setDeviceBanned(false);
    setDeviceMessage('проверяем это устройство...');

    const requestDeviceAccess = async () => {
      try {
        const deviceKey = getPersistentDeviceKey(deviceKeyRef);
        const descriptor = getDeviceDescriptor();
        const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
          body: { action: 'request', device_key: deviceKey, ...descriptor },
        });
        if (error) throw error;
        if (!active) return;
        if (data?.banned) {
          setDeviceBanned(true);
          setDeviceChallengeRequired(false);
          const until = data.banned_until ? ` до ${new Date(data.banned_until).toLocaleString('ru-RU')}` : '';
          setDeviceMessage(`аккаунт заблокирован на платформе. причина: ${data.reason || 'не указана'}${until}`);
          return;
        }
        if (data?.verified) {
          setDeviceBanned(false);
          setDeviceReady(true);
          setDeviceIsTrusted(Boolean(data.is_trusted));
          setDeviceTrustedAt(data.trusted_at ?? null);
          setDeviceChallengeRequired(false);
          setDeviceMessage('');
        } else {
          setDeviceChallengeRequired(true);
          setDeviceMessage(data?.message || 'введи код из письма, чтобы подтвердить новое устройство');
        }
      } catch (error) {
        if (!active) return;
        setDeviceChallengeRequired(false);
        setDeviceMessage(`не удалось проверить устройство: ${makeError(error, 'сервис защиты недоступен')}`);
      } finally {
        if (active) setDeviceChecking(false);
      }
    };

    void requestDeviceAccess();
    return () => { active = false; };
  }, [session?.user.id]);

  // Trust is calculated by the database; this timer only asks the server again at the 48-hour mark.
  useEffect(() => {
    if (!session || !deviceReady || deviceIsTrusted || !deviceTrustedAt) return;
    const delay = Math.max(0, new Date(deviceTrustedAt).getTime() - Date.now()) + 1500;
    const timer = window.setTimeout(async () => {
      const { data, error } = await supabase.rpc('get_my_device_status');
      if (error) return;
      const row = Array.isArray(data) ? data[0] : data;
      if (row?.is_trusted) {
        setDeviceIsTrusted(true);
        setDeviceTrustedAt(row.trusted_at ?? deviceTrustedAt);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [session?.user.id, deviceReady, deviceIsTrusted, deviceTrustedAt]);

  // Keep the device list's last-active timestamp current without sending it on every render.
  useEffect(() => {
    if (!session || !deviceReady) return;
    const touch = async () => {
      const { error } = await supabase.rpc('touch_my_device');
      if (error) console.warn('device activity update:', error.message);
    };
    void touch();
    const timer = window.setInterval(() => void touch(), 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [session?.user.id, deviceReady]);

  // Load the current user's profile.
  const loadMyProfile = useCallback(async (userId: string) => {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, username, display_name, bio, avatar_url')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      setNotice(`ошибка загрузки профиля: ${error.message}`);
      return;
    }

    setMyProfile((data as Profile | null) ?? null);
  }, []);

  // Load account settings from Supabase. These preferences follow the account across devices.
  useEffect(() => {
    if (!session) {
      setUserSettings(DEFAULT_USER_SETTINGS);
      setNotificationSoundEnabled(DEFAULT_USER_SETTINGS.notification_sound_enabled);
      return;
    }
    if (!deviceReady) return;
    let active = true;
    void supabase
      .from('user_settings')
      .select('theme, accent_color, message_font_size, message_radius, show_online_status, notifications_enabled, notification_sound_enabled, new_year_effects_enabled')
      .eq('user_id', session.user.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setNotice(`не удалось загрузить настройки: ${error.message}`);
          return;
        }
        const next = { ...DEFAULT_USER_SETTINGS, ...(data ?? {}) } as UserSettings;
        setUserSettings(next);
        setNotificationSoundEnabled(next.notification_sound_enabled);
      });
    return () => { active = false; };
  }, [session, deviceReady]);

  useEffect(() => {
    if (!session) {
      setCloudPasswordEnabled(false);
      setCloudPasswordStatusLoaded(false);
      setCloudPasswordStatusMessage('');
    }
  }, [session?.user.id]);

  useEffect(() => {
    if (!session) {
      setMyRole('user');
      setAdminTarget(null);
      return;
    }
    if (!deviceReady) return;
    let active = true;
    void supabase.rpc('get_my_platform_role')
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setMyRole('user');
          return;
        }
        setMyRole(typeof data === 'string' ? data : 'user');
      });
    return () => { active = false; };
  }, [session, deviceReady]);

  async function saveUserSetting<K extends keyof UserSettings>(key: K, value: UserSettings[K]) {
    if (!session) return;
    const previousValue = userSettings[key];
    setUserSettings((current) => ({ ...current, [key]: value }));
    if (key === 'notification_sound_enabled') setNotificationSoundEnabled(Boolean(value));
    setSettingsBusy(true);

    const write = settingsQueueRef.current.catch(() => undefined).then(async () => {
      const { error } = await supabase
        .from('user_settings')
        .upsert(
          { user_id: session.user.id, [key]: value, updated_at: new Date().toISOString() } as never,
          { onConflict: 'user_id' },
        );

      if (!error) return;

      // Restore the last value confirmed by the database, not a stale optimistic value.
      const { data: persisted, error: readError } = await supabase
        .from('user_settings')
        .select(String(key))
        .eq('user_id', session.user.id)
        .maybeSingle();

      if (!readError && persisted && key in persisted) {
        const persistedRecord = persisted as unknown as Record<string, unknown>;
        const persistedValue = persistedRecord[key] as UserSettings[K];
        setUserSettings((current) => ({ ...current, [key]: persistedValue }));
        if (key === 'notification_sound_enabled') setNotificationSoundEnabled(Boolean(persistedValue));
      } else {
        setUserSettings((current) => current[key] === value ? { ...current, [key]: previousValue } : current);
        if (key === 'notification_sound_enabled') setNotificationSoundEnabled(Boolean(previousValue));
      }
      throw error;
    });

    settingsQueueRef.current = write;
    try {
      await write;
    } catch (error) {
      setNotice(`не удалось сохранить настройку: ${makeError(error, 'ошибка базы данных')}. проверь RLS таблицы user_settings.`);
    } finally {
      setSettingsBusy(false);
    }
  }

  async function loadGiftData() {
    if (!session || !deviceReady) return;
    const [{ data: balance, error: balanceError }, { data: catalog, error: catalogError }, { data: gifts, error: giftsError }] = await Promise.all([
      supabase.rpc('get_my_star_balance'),
      supabase.from('gift_catalog')
        .select('id, name, icon, price, is_nft, rarity, is_limited, max_supply, issued_count, max_level, upgradeable')
        .eq('active', true)
        .order('sort_order'),
      supabase.rpc('list_my_gifts'),
    ]);
    if (balanceError) setNotice(`не удалось загрузить звёзды: ${balanceError.message}`);
    else setStarBalance(Number(balance ?? 0));
    if (catalogError) setNotice(`не удалось загрузить каталог подарков: ${catalogError.message}`);
    else setGiftCatalog((catalog ?? []) as GiftCatalogItem[]);
    if (giftsError) setNotice(`не удалось загрузить коллекцию подарков: ${giftsError.message}`);
    else setReceivedGifts((gifts ?? []) as ReceivedGift[]);
  }

  async function sendRhythmGift(giftId: string) {
    const target = giftRecipientTarget ?? (selectedChat?.partner
      ? { id: selectedChat.partner.id, username: selectedChat.partner.username, isSelf: false }
      : null);
    if (!session || !target || giftBusy) return;

    const activeConversationId = selectedChat?.id ?? null;
    setGiftBusy(true);
    const { error } = await supabase.rpc('send_rhythm_gift', {
      p_recipient_id: target.id,
      p_gift_id: giftId,
      p_message: giftMessage.trim(),
    });
    setGiftBusy(false);
    if (error) {
      const message = error.message ?? '';
      const friendly = message.includes('not_enough_stars')
        ? 'не хватает звёзд для этого подарка'
        : message.includes('gift_sold_out')
          ? 'лимитированная серия уже закончилась'
          : message.includes('conversation_not_found')
            ? 'не удалось найти этот диалог. обнови список чатов и попробуй снова'
            : `не удалось отправить подарок: ${message}`;
      setNotice(friendly);
      return;
    }

    const selectedGift = giftCatalog.find((gift) => gift.id === giftId);
    setGiftPickerOpen(false);
    setGiftMessage('');
    setGiftRecipientTarget(null);
    const refreshTasks: Promise<unknown>[] = [loadChats(session.user.id), loadGiftData()];
    if (!target.isSelf && activeConversationId && selectedChat?.partner.id === target.id) {
      refreshTasks.push(loadMessages(activeConversationId));
    }
    await Promise.all(refreshTasks);
    setNotice(target.isSelf
      ? `ты подарил себе ${selectedGift?.is_nft ? 'NFT-подарок' : 'подарок'} «${selectedGift?.name ?? 'Rhythm'}»`
      : `${selectedGift?.is_nft ? 'NFT-подарок' : 'подарок'} отправлен пользователю @${target.username}`);
  }

  async function upgradeReceivedGift(gift: ReceivedGift) {
    if (!session || giftUpgradeBusyId) return;
    setGiftUpgradeBusyId(gift.gift_id);
    const { data, error } = await supabase.rpc('upgrade_rhythm_gift', { p_user_gift_id: gift.gift_id });
    setGiftUpgradeBusyId(null);
    if (error) {
      const message = error.message ?? '';
      setNotice(message.includes('not_enough_stars')
        ? 'не хватает звёзд для улучшения'
        : message.includes('gift_max_level')
          ? 'у подарка уже максимальный уровень'
          : `не удалось улучшить подарок: ${message}`);
      return;
    }
    await loadGiftData();
    const nextLevel = Number((data as { level?: number } | null)?.level ?? gift.level + 1);
    setNotice(`подарок улучшен до ${nextLevel} уровня`);
  }

  async function grantStarsToTarget() {
    if (!adminTarget || myRole !== 'owner' || !deviceIsTrusted || adminBusy) return;
    const amount = Number(adminStarGrant);
    if (!Number.isInteger(amount) || amount < 1 || amount > 1000000) {
      setNotice('введи число звёзд от 1 до 1 000 000');
      return;
    }
    setAdminBusy(true);
    const { error } = await supabase.rpc('admin_grant_stars', { p_target_user: adminTarget.id, p_amount: amount });
    setAdminBusy(false);
    if (error) setNotice(`не удалось начислить звёзды: ${error.message}`);
    else setNotice(`начислено ${amount} звёзд пользователю @${adminTarget.username}`);
  }

  async function loadCloudPasswordStatus() {
    if (!session || !deviceReady) return;
    setCloudPasswordStatusLoading(true);
    setCloudPasswordStatusMessage('');
    try {
      const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
        body: { action: 'cloud_password_status', device_key: getPersistentDeviceKey(deviceKeyRef) },
      });
      if (error || data?.error) {
        const message = makeError(error ?? data?.error, 'ошибка сервера');
        setCloudPasswordStatusLoaded(false);
        setCloudPasswordStatusMessage(`не удалось проверить статус: ${message}`);
        setNotice(`не удалось проверить облачный пароль: ${message}`);
        return;
      }
      setCloudPasswordEnabled(Boolean(data?.enabled));
      setCloudPasswordStatusLoaded(true);
      setCloudPasswordStatusMessage(Boolean(data?.enabled)
        ? 'защита включена: на новом устройстве после кода из почты потребуется облачный пароль.'
        : 'защита выключена: после кода из почты вход завершится без дополнительного пароля.');
    } catch (error) {
      const message = makeError(error, 'ошибка соединения');
      setCloudPasswordStatusLoaded(false);
      setCloudPasswordStatusMessage(`не удалось проверить статус: ${message}`);
      setNotice(`не удалось проверить облачный пароль: ${message}`);
    } finally {
      setCloudPasswordStatusLoading(false);
    }
  }

  async function saveCloudPassword() {
    if (!session || !deviceReady) return;
    if (!deviceIsTrusted) {
      setNotice('включить или изменить облачный пароль можно только с доверенного устройства');
      return;
    }
    if (!cloudPasswordStatusLoaded) {
      setNotice('сначала проверь статус облачного пароля');
      return;
    }
    if (cloudPasswordBusy) return;
    if (!cloudPassword || cloudPassword.length < 8 || cloudPassword.length > 128) {
      setNotice('облачный пароль должен содержать от 8 до 128 символов');
      return;
    }
    if (cloudPassword !== cloudPasswordConfirm) {
      setNotice('пароли не совпадают');
      return;
    }
    setCloudPasswordBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
        body: {
          action: 'set_cloud_password',
          device_key: getPersistentDeviceKey(deviceKeyRef),
          password: cloudPassword,
          current_password: cloudPasswordCurrent,
        },
      });
      if (error || !data?.enabled) {
        setCloudPasswordStatusMessage('не удалось сохранить облачный пароль. проверь текущий пароль и подключение.');
        setNotice(data?.error === 'current_cloud_password_invalid' ? 'текущий облачный пароль указан неверно' : makeError(error ?? data?.error, 'не удалось сохранить облачный пароль'));
        return;
      }
      setCloudPasswordEnabled(true);
      setCloudPasswordStatusLoaded(true);
      setCloudPasswordStatusMessage('защита включена. на новом устройстве сначала потребуется код из почты, затем этот пароль.');
      setCloudPassword('');
      setCloudPasswordConfirm('');
      setCloudPasswordCurrent('');
      setNotice('облачный пароль включён. на новых устройствах он будет запрашиваться после кода из почты.');
    } catch (error) {
      setCloudPasswordStatusMessage('не удалось сохранить облачный пароль. проверь подключение и повтори попытку.');
      setNotice(makeError(error, 'не удалось сохранить облачный пароль'));
    } finally {
      setCloudPasswordBusy(false);
    }
  }

  async function disableCloudPassword() {
    if (!session || !deviceReady) return;
    if (!deviceIsTrusted) {
      setNotice('отключить облачный пароль можно только с доверенного устройства');
      return;
    }
    if (!cloudPasswordStatusLoaded || !cloudPasswordEnabled) {
      setNotice('сначала проверь статус облачного пароля');
      return;
    }
    if (cloudPasswordBusy) return;
    if (!cloudPasswordCurrent) {
      setNotice('введи текущий облачный пароль для отключения');
      return;
    }
    setCloudPasswordBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
        body: { action: 'disable_cloud_password', device_key: getPersistentDeviceKey(deviceKeyRef), current_password: cloudPasswordCurrent },
      });
      if (error || data?.enabled !== false) {
        setCloudPasswordStatusMessage('не удалось отключить облачный пароль. проверь текущий пароль.');
        setNotice(data?.error === 'current_cloud_password_invalid' ? 'текущий облачный пароль указан неверно' : makeError(error ?? data?.error, 'не удалось отключить облачный пароль'));
        return;
      }
      setCloudPasswordEnabled(false);
      setCloudPasswordStatusLoaded(true);
      setCloudPasswordStatusMessage('защита выключена. новые устройства будут входить только после подтверждения кода из почты.');
      setCloudPasswordCurrent('');
      setCloudPassword('');
      setCloudPasswordConfirm('');
      setNotice('облачный пароль отключён');
    } catch (error) {
      setCloudPasswordStatusMessage('не удалось отключить облачный пароль. проверь подключение и повтори попытку.');
      setNotice(makeError(error, 'не удалось отключить облачный пароль'));
    } finally {
      setCloudPasswordBusy(false);
    }
  }

  async function verifyNewDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || deviceCode.trim().length !== 6) return;
    setDeviceChecking(true);
    setDeviceMessage('проверяем код...');
    try {
      const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
        body: { action: 'verify', device_key: getPersistentDeviceKey(deviceKeyRef), code: deviceCode.trim() },
      });
      if (error) throw error;
      if (data?.banned) {
        setDeviceBanned(true);
        setDeviceChallengeRequired(false);
        const until = data.banned_until ? ` до ${new Date(data.banned_until).toLocaleString('ru-RU')}` : '';
        setDeviceMessage(`аккаунт заблокирован на платформе. причина: ${data.reason || 'не указана'}${until}`);
        return;
      }
      if (data?.cloud_password_required) {
        setDeviceCloudPasswordRequired(true);
        setDeviceMessage('код подтверждён. теперь введи облачный пароль.');
        return;
      }
      if (!data?.verified) throw new Error('код не подтверждён');
      setDeviceReady(true);
      setDeviceChallengeRequired(false);
      setDeviceCloudPasswordRequired(false);
      setDeviceIsTrusted(Boolean(data.is_trusted));
      setDeviceTrustedAt(data.trusted_at ?? null);
      setDeviceCode('');
      setDeviceCloudPassword('');
      setDeviceMessage('устройство подтверждено. доступ к rhythm открыт.');
    } catch (error) {
      setDeviceMessage(makeError(error, 'неверный или просроченный код'));
    } finally {
      setDeviceChecking(false);
    }
  }


  async function verifyDeviceCloudPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || !deviceCloudPassword) return;
    setDeviceChecking(true);
    setDeviceMessage('проверяем облачный пароль...');
    try {
      const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
        body: {
          action: 'verify_cloud_password',
          device_key: getPersistentDeviceKey(deviceKeyRef),
          password: deviceCloudPassword,
        },
      });
      if (error) throw error;
      if (!data?.verified) throw new Error(data?.error || 'облачный пароль не подтверждён');
      setDeviceReady(true);
      setDeviceChallengeRequired(false);
      setDeviceCloudPasswordRequired(false);
      setDeviceIsTrusted(Boolean(data.is_trusted));
      setDeviceTrustedAt(data.trusted_at ?? null);
      setDeviceCode('');
      setDeviceCloudPassword('');
      setDeviceMessage('устройство подтверждено. доступ к rhythm открыт.');
    } catch (error) {
      setDeviceMessage(makeError(error, 'неверный облачный пароль'));
    } finally {
      setDeviceChecking(false);
    }
  }

  async function resendDeviceCode() {
    if (!session || deviceChecking) return;
    setDeviceCloudPasswordRequired(false);
    setDeviceCloudPassword('');
    setDeviceChecking(true);
    try {
      const descriptor = getDeviceDescriptor();
      const { data, error } = await supabase.functions.invoke('rhythm-device-auth', {
        body: { action: 'request', device_key: getPersistentDeviceKey(deviceKeyRef), ...descriptor },
      });
      if (error) throw error;
      if (data?.banned) {
        setDeviceBanned(true);
        setDeviceChallengeRequired(false);
        const until = data.banned_until ? ` до ${new Date(data.banned_until).toLocaleString('ru-RU')}` : '';
        setDeviceMessage(`аккаунт заблокирован на платформе. причина: ${data.reason || 'не указана'}${until}`);
        return;
      }
      setDeviceBanned(false);
      if (data?.verified) {
        setDeviceReady(true);
        setDeviceIsTrusted(Boolean(data.is_trusted));
        setDeviceTrustedAt(data.trusted_at ?? null);
        setDeviceChallengeRequired(false);
        setDeviceMessage('устройство уже подтверждено');
      } else {
        setDeviceChallengeRequired(true);
        setDeviceMessage(data?.message || 'проверь почту. код действует 10 минут.');
      }
    } catch (error) {
      setDeviceMessage(makeError(error, 'не удалось отправить код повторно'));
    } finally {
      setDeviceChecking(false);
    }
  }

  async function refreshDeviceList() {
    if (!deviceReady) return;
    setDeviceListBusy(true);
    await supabase.rpc('touch_my_device');
    const { data, error } = await supabase.rpc('list_my_devices');
    setDeviceListBusy(false);
    if (error) {
      setNotice(`не удалось загрузить устройства: ${error.message}`);
      return;
    }
    setDeviceList((data ?? []) as DeviceInfo[]);
  }

  async function revokeDevice(deviceId: string) {
    if (!deviceIsTrusted || deviceListBusy) return;
    setDeviceListBusy(true);
    const { error } = await supabase.rpc('revoke_my_device', { p_device_id: deviceId });
    setDeviceListBusy(false);
    if (error) {
      setNotice(error.message.includes('trusted_device_required') ? 'управление устройствами откроется после 48 часов' : `не удалось отключить устройство: ${error.message}`);
      return;
    }
    await refreshDeviceList();
    setNotice('доступ выбранного устройства отключён');
  }

  async function revokeAllOtherDevices() {
    if (!deviceIsTrusted || deviceListBusy) return;
    const confirmed = window.confirm('отключить все остальные устройства? текущее устройство останется авторизованным.');
    if (!confirmed) return;
    setDeviceListBusy(true);
    const { data, error } = await supabase.rpc('revoke_all_other_devices');
    if (error) {
      setDeviceListBusy(false);
      setNotice(error.message.includes('trusted_device_required') ? 'управление устройствами откроется после 48 часов' : `не удалось отключить устройства: ${error.message}`);
      return;
    }
    const { error: authError } = await supabase.auth.signOut({ scope: 'others' });
    setDeviceListBusy(false);
    await refreshDeviceList();
    if (authError) {
      setNotice(`доступ к ${Number(data ?? 0)} другим устройствам отключён в rhythm, но Supabase не подтвердил отзыв их refresh-сессий: ${authError.message}`);
      return;
    }
    setNotice(`отключено других устройств: ${Number(data ?? 0)}`);
  }

  useEffect(() => {
    if (activePage === 'settings' && deviceReady) { void refreshDeviceList(); void loadCloudPasswordStatus(); }
    if (activePage === 'profile' && deviceReady) void loadGiftData();
  }, [activePage, deviceReady, session?.user.id]);

  useEffect(() => {
    let active = true;
    if (!viewedProfile || !session || !deviceReady) {
      setViewedProfileGifts([]);
      setViewedProfileGiftsLoading(false);
      setViewedProfileGiftsError('');
      return () => { active = false; };
    }

    setViewedProfileGifts([]);
    setViewedProfileGiftsLoading(true);
    setViewedProfileGiftsError('');
    void (async () => {
      const { data, error } = await supabase.rpc('list_profile_gifts', {
        p_profile_user_id: viewedProfile.id,
      });
      if (!active) return;
      if (error) {
        setViewedProfileGiftsError(error.message);
        setViewedProfileGifts([]);
      } else {
        setViewedProfileGifts((data ?? []) as ReceivedGift[]);
      }
      setViewedProfileGiftsLoading(false);
    })();

    return () => { active = false; };
  }, [viewedProfile, session?.user.id, deviceReady]);

  async function loadChatWallpaper(ownerId: string, partnerId: string) {
    const { data, error } = await supabase
      .from('chat_wallpapers')
      .select('owner_id, partner_id, wallpaper_path, wallpaper_type, wallpaper_dim, wallpaper_blur')
      .eq('owner_id', ownerId)
      .eq('partner_id', partnerId)
      .maybeSingle();
    if (error) {
      if (error.code !== '42P01') setNotice(`не удалось загрузить обои: ${error.message}`);
      setChatWallpaper(null);
      return;
    }
    const wallpaper = data as ChatWallpaper | null;
    if (wallpaper?.wallpaper_path && wallpaper.wallpaper_type === 'image') {
      const { data: signed, error: signedError } = await supabase.storage
        .from('wallpapers').createSignedUrl(wallpaper.wallpaper_path, 3600);
      if (signedError) {
        setNotice(`не удалось открыть обои: ${signedError.message}`);
        setChatWallpaper(wallpaper);
        return;
      }
      setChatWallpaper({ ...wallpaper, imageUrl: signed.signedUrl });
    } else {
      setChatWallpaper(wallpaper ?? null);
    }
  }

  useEffect(() => {
    if (!session || !deviceReady || !selectedChat) {
      setChatWallpaper(null);
      return;
    }
    void loadChatWallpaper(session.user.id, selectedChat.partner.id);
  }, [session, deviceReady, selectedChatId]);

  async function uploadChatWallpaper(file?: File | null) {
    if (!session || !selectedChat || !file || wallpaperBusy) return;
    if (!file.type.startsWith('image/')) {
      setNotice('обои должны быть изображением');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setNotice('максимальный размер обоев — 8 мб');
      return;
    }
    setWallpaperBusy(true);
    try {
      const extension = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
      const path = `${session.user.id}/${selectedChat.partner.id}/${Date.now()}.${extension}`;
      const { error: uploadError } = await supabase.storage.from('wallpapers').upload(path, file, {
        upsert: true,
        contentType: file.type,
      });
      if (uploadError) throw uploadError;
      const { error: rowError } = await supabase.from('chat_wallpapers').upsert({
        owner_id: session.user.id,
        partner_id: selectedChat.partner.id,
        wallpaper_path: path,
        wallpaper_type: 'image',
        wallpaper_dim: 25,
        wallpaper_blur: 0,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'owner_id,partner_id' });
      if (rowError) throw rowError;
      await loadChatWallpaper(session.user.id, selectedChat.partner.id);
      setNotice(`обои для @${selectedChat.partner.username} сохранены`);
    } catch (error) {
      setNotice(makeError(error, 'не удалось сохранить обои'));
    } finally {
      setWallpaperBusy(false);
      if (wallpaperInputRef.current) wallpaperInputRef.current.value = '';
    }
  }

  async function resetChatWallpaper() {
    if (!session || !selectedChat || wallpaperBusy) return;
    setWallpaperBusy(true);
    try {
      const oldPath = chatWallpaper?.wallpaper_path;
      const { error } = await supabase.from('chat_wallpapers').upsert({
        owner_id: session.user.id,
        partner_id: selectedChat.partner.id,
        wallpaper_path: null,
        wallpaper_type: 'default',
        wallpaper_dim: 0,
        wallpaper_blur: 0,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'owner_id,partner_id' });
      if (error) throw error;
      if (oldPath) await supabase.storage.from('wallpapers').remove([oldPath]);
      setChatWallpaper(null);
      setNotice('для этого чата восстановлены стандартные обои');
    } catch (error) {
      setNotice(makeError(error, 'не удалось сбросить обои'));
    } finally {
      setWallpaperBusy(false);
    }
  }

  async function findAdminTarget() {
    if (!['owner', 'admin', 'moderator'].includes(myRole)) return;
    const username = adminLookupInput.trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(username)) {
      setNotice('введи корректный username');
      return;
    }
    setAdminBusy(true);
    try {
      const { data: profile, error } = await supabase.from('profiles')
        .select('id, username, display_name, bio, avatar_url').eq('username', username).maybeSingle();
      if (error) throw error;
      if (!profile) {
        setAdminTarget(null);
        setNotice('пользователь не найден');
        return;
      }
      const [{ data: roleRow, error: roleError }, { data: banRows, error: banError }] = await Promise.all([
        supabase.from('user_roles').select('role').eq('user_id', profile.id).maybeSingle(),
        supabase.rpc('admin_get_user_ban', { p_target_user: profile.id }),
      ]);
      if (roleError) throw roleError;
      if (banError) throw banError;
      const ban = Array.isArray(banRows) ? banRows[0] : banRows;
      setAdminTarget({
        ...(profile as Profile),
        role: roleRow?.role ?? 'user',
        is_banned: Boolean(ban?.is_banned),
        ban_reason: ban?.reason ?? null,
      });
      setAdminTargetRole(roleRow?.role ?? 'user');
    } catch (error) {
      setNotice(makeError(error, 'не удалось найти пользователя'));
    } finally {
      setAdminBusy(false);
    }
  }

  async function setAdminTargetRoleAction() {
    if (!adminTarget || myRole !== 'owner' || adminBusy) return;
    setAdminBusy(true);
    try {
      const { error } = await supabase.rpc('admin_set_user_role', {
        p_target_user: adminTarget.id,
        p_new_role: adminTargetRole,
      });
      if (error) throw error;
      setAdminTarget((current) => current ? { ...current, role: adminTargetRole } : current);
      setNotice(`роль пользователя @${adminTarget.username} обновлена`);
    } catch (error) {
      setNotice(makeError(error, 'не удалось изменить роль'));
    } finally {
      setAdminBusy(false);
    }
  }

  async function toggleAdminBan() {
    if (!adminTarget || !['owner', 'admin', 'moderator'].includes(myRole) || adminBusy) return;
    setAdminBusy(true);
    try {
      if (adminTarget.is_banned) {
        const { error } = await supabase.rpc('admin_unban_user', { p_target_user: adminTarget.id });
        if (error) throw error;
        setAdminTarget((current) => current ? { ...current, is_banned: false, ban_reason: null } : current);
        setNotice(`бан @${adminTarget.username} снят`);
      } else {
        const reason = window.prompt('причина глобальной блокировки:')?.trim();
        if (!reason) return;
        const { error } = await supabase.rpc('admin_ban_user', {
          p_target_user: adminTarget.id,
          p_reason: reason,
          p_banned_until: null,
        });
        if (error) throw error;
        setAdminTarget((current) => current ? { ...current, is_banned: true, ban_reason: reason } : current);
        setNotice(`пользователь @${adminTarget.username} заблокирован на платформе`);
      }
    } catch (error) {
      setNotice(makeError(error, 'не удалось выполнить действие'));
    } finally {
      setAdminBusy(false);
    }
  }

  // Keep edit fields synchronized with the latest saved profile.
  useEffect(() => {
    if (!myProfile) return;
    setEditUsername(myProfile.username);
    setEditDisplayName(myProfile.display_name);
    setEditBio(myProfile.bio ?? '');
  }, [myProfile]);

  // Load conversations and their other participants.
  const loadChats = useCallback(async (userId: string) => {
    setLoadingChats(true);

    try {
      const { data: membershipData, error: membershipError } =
        await supabase
          .from('conversation_members')
          .select('conversation_id, user_id')
          .eq('user_id', userId);

      if (membershipError) throw membershipError;

      const memberships = (membershipData ?? []) as Membership[];
      const conversationIds = [
        ...new Set(memberships.map((item) => item.conversation_id)),
      ];

      if (conversationIds.length === 0) {
        setChats([]);
        setSelectedChatId(null);
        return;
      }

      const { data: conversationData, error: conversationError } =
        await supabase
          .from('conversations')
          .select('id, kind, created_at')
          .in('id', conversationIds)
          .eq('kind', 'direct');

      if (conversationError) throw conversationError;

      const conversations = (conversationData ?? []) as Conversation[];
      const directIds = conversations.map((item) => item.id);

      if (directIds.length === 0) {
        setChats([]);
        setSelectedChatId(null);
        return;
      }

      const { data: memberData, error: memberError } = await supabase
        .from('conversation_members')
        .select('conversation_id, user_id')
        .in('conversation_id', directIds);

      if (memberError) throw memberError;

      const members = (memberData ?? []) as Membership[];
      const partnerIds = [
        ...new Set(
          members
            .filter((member) => member.user_id !== userId)
            .map((member) => member.user_id),
        ),
      ];

      if (partnerIds.length === 0) {
        setChats([]);
        setSelectedChatId(null);
        return;
      }

      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .select('id, username, display_name, bio, avatar_url')
        .in('id', partnerIds);

      if (profileError) throw profileError;

      const profiles = (profileData ?? []) as Profile[];
      const profileMap = new Map(
        profiles.map((profile) => [profile.id, profile]),
      );

      const { data: messageData, error: messageError } = await supabase
        .from('messages')
        .select(
          'id, conversation_id, sender_id, content, message_type, created_at, deleted_at, media_path, mime_type, file_size, duration_seconds',
        )
        .in('conversation_id', directIds)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(500);

      if (messageError) throw messageError;

      const latestMessages = new Map<string, Message>();
      for (const message of (messageData ?? []) as Message[]) {
        if (!latestMessages.has(message.conversation_id)) {
          latestMessages.set(message.conversation_id, message);
        }
      }

      const chatList: Chat[] = conversations
        .map((conversation) => {
          const partnerMembership = members.find(
            (member) =>
              member.conversation_id === conversation.id &&
              member.user_id !== userId,
          );

          if (!partnerMembership) return null;
          const partner = profileMap.get(partnerMembership.user_id);
          if (!partner) return null;

          return {
            id: conversation.id,
            created_at: conversation.created_at,
            partner,
            lastMessage: latestMessages.get(conversation.id) ?? null,
          };
        })
        .filter((chat): chat is Chat => chat !== null)
        .sort((a, b) => {
          const timeA = a.lastMessage?.created_at ?? a.created_at;
          const timeB = b.lastMessage?.created_at ?? b.created_at;
          return new Date(timeB).getTime() - new Date(timeA).getTime();
        });

      setChats(chatList);
      setSelectedChatId((current) => {
        if (current && chatList.some((chat) => chat.id === current)) {
          return current;
        }
        return chatList[0]?.id ?? null;
      });
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : 'не удалось загрузить список чатов',
      );
    } finally {
      setLoadingChats(false);
    }
  }, []);

  // Load groups and channels into the main chats list.
  const loadSidebarCommunities = useCallback(async (userId: string) => {
    try {
      const { data: memberships, error: membershipError } = await supabase
        .from('conversation_members')
        .select('conversation_id, role')
        .eq('user_id', userId);
      if (membershipError) throw membershipError;

      const groupIds = [...new Set((memberships ?? []).map((row: { conversation_id: string }) => row.conversation_id))];
      if (groupIds.length) {
        const { data: groupRows, error: groupError } = await supabase
          .from('conversations')
          .select('id, title, created_at')
          .in('id', groupIds)
          .eq('kind', 'group')
          .order('created_at', { ascending: false });
        if (groupError) throw groupError;

        const rows = groupRows ?? [];
        const { data: memberRows, error: memberError } = rows.length
          ? await supabase.from('conversation_members').select('conversation_id').in('conversation_id', rows.map((row: { id: string }) => row.id))
          : { data: [], error: null };
        if (memberError) throw memberError;

        const counts = new Map<string, number>();
        for (const row of memberRows ?? []) {
          counts.set(row.conversation_id, (counts.get(row.conversation_id) ?? 0) + 1);
        }

        setSidebarGroups(rows.map((row: { id: string; title: string | null; created_at: string }) => ({
          id: row.id,
          title: row.title ?? 'группа без названия',
          created_at: row.created_at,
          memberCount: counts.get(row.id) ?? 0,
          myRole: ((memberships ?? []).find((membership: { conversation_id: string; role?: string }) => membership.conversation_id === row.id)?.role ?? 'member') as GroupSummary['myRole'],
        })));
      } else {
        setSidebarGroups([]);
      }

      const { data: channelRows, error: channelError } = await supabase
        .from('channels')
        .select('id, title, slug, description, owner_id, is_public')
        .order('created_at', { ascending: false });
      if (channelError) throw channelError;

      const rows = channelRows ?? [];
      const { data: channelMemberships, error: channelMembershipError } = rows.length
        ? await supabase
            .from('channel_members')
            .select('channel_id')
            .eq('user_id', userId)
            .in('channel_id', rows.map((row: { id: string }) => row.id))
        : { data: [], error: null };
      if (channelMembershipError) throw channelMembershipError;

      const joinedIds = new Set((channelMemberships ?? []).map((row: { channel_id: string }) => row.channel_id));
      setSidebarChannels(rows.map((row: Omit<ChannelSummary, 'joined'>) => ({
        ...row,
        joined: joinedIds.has(row.id) || row.owner_id === userId,
      })));
    } catch (error) {
      setNotice(error instanceof Error ? `не удалось обновить список групп и каналов: ${error.message}` : 'не удалось обновить группы и каналы');
    }
  }, []);

  // Load only blocks made by this account. These are personal blocks, not bans.
  const loadBlockedUsers = useCallback(async (userId: string) => {
    const { data: rows, error } = await supabase
      .from('user_blocks')
      .select('blocked_id')
      .eq('blocker_id', userId);
    if (error) throw error;

    const ids: string[] = Array.from(new Set<string>(
      ((rows ?? []) as Array<{ blocked_id: string }>).map((row) => row.blocked_id),
    ));
    setBlockedUserIds(ids);

    if (!ids.length) {
      setBlockedProfiles([]);
      return;
    }

    const { data: profiles, error: profileError } = await supabase
      .from('profiles')
      .select('id, username, display_name, bio, avatar_url')
      .in('id', ids);
    if (profileError) throw profileError;
    setBlockedProfiles((profiles ?? []) as Profile[]);
  }, []);

  // Clean up this account's expired stories through the Storage API.
  // Supabase Storage objects must not be deleted by issuing SQL against storage.objects.
  const cleanupExpiredOwnStories = useCallback(async (userId: string) => {
    const { data: expiredRows, error } = await supabase
      .from('stories')
      .select('id, media_path')
      .eq('user_id', userId)
      .lte('expires_at', new Date().toISOString());
    if (error) throw error;

    const rows = (expiredRows ?? []) as Array<{ id: string; media_path: string }>;
    if (!rows.length) return;

    const paths = rows.map((row) => row.media_path).filter(Boolean);
    if (paths.length) {
      const { error: storageError } = await supabase.storage
        .from('story-media')
        .remove(paths);
      if (storageError) throw storageError;
    }

    const { error: deleteError } = await supabase
      .from('stories')
      .delete()
      .eq('user_id', userId)
      .in('id', rows.map((row) => row.id));
    if (deleteError) throw deleteError;
  }, []);

  // Load active stories and signed media URLs. Expired stories are excluded by RLS and this query.
  const loadStories = useCallback(async () => {
    const { data: rows, error } = await supabase
      .from('stories')
      .select('id, user_id, media_type, media_path, caption, duration_seconds, duration_hours, created_at, expires_at')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;

    const storyRows = rows ?? [];
    if (!storyRows.length) {
      setStoryItems([]);
      return;
    }

    const userIds = [...new Set(storyRows.map((row: { user_id: string }) => row.user_id))];
    const { data: profiles, error: profileError } = await supabase
      .from('profiles')
      .select('id, username, display_name, bio, avatar_url')
      .in('id', userIds);
    if (profileError) throw profileError;

    const profileMap = new Map<string, Profile>(
      ((profiles ?? []) as Profile[]).map((profile) => [profile.id, profile]),
    );

    const mapped = await Promise.all(storyRows.map(async (row: any) => {
      const remainingSeconds = Math.max(
        1,
        Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000),
      );
      const { data: signed } = await supabase.storage
        .from('story-media')
        .createSignedUrl(row.media_path, Math.min(3600, remainingSeconds));
      const author = profileMap.get(row.user_id);
      if (!author) return null;
      return {
        ...row,
        author,
        mediaUrl: signed?.signedUrl ?? null,
        duration_hours: Number(row.duration_hours) === 48 ? 48 : 24,
      } as StoryEntry;
    }));

    setStoryItems(mapped.filter((item): item is StoryEntry => item !== null));
  }, []);

  // Load messages for the selected conversation and refresh delivery/read receipts.
  const loadMessages = useCallback(async (conversationId: string, markAsRead = true) => {
    setLoadingMessages(true);

    try {
      const { data, error } = await supabase
        .from('messages')
        .select(
          'id, conversation_id, sender_id, content, message_type, created_at, deleted_at, media_path, mime_type, file_size, duration_seconds',
        )
        .eq('conversation_id', conversationId)
        .is('deleted_at', null)
        .order('created_at', { ascending: true })
        .limit(100);

      if (error) throw error;
      const loadedMessages = (data ?? []) as Message[];
      setMessages(loadedMessages);

      const currentUserId = session?.user.id;
      if (currentUserId) {
        const incomingIds = loadedMessages
          .filter((message) => message.sender_id !== currentUserId)
          .map((message) => message.id);
        await markMessagesReceived(conversationId, incomingIds, markAsRead);

        try {
          const summaries = await fetchMessageReceiptSummaries(conversationId, loadedMessages, currentUserId);
          setMessageReceiptStatuses(summaries);
        } catch (receiptError) {
          console.warn('Rhythm receipt summaries are unavailable:', receiptError);
          setMessageReceiptStatuses({});
        }
      } else {
        setMessageReceiptStatuses({});
      }
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `ошибка загрузки сообщений: ${error.message}`
          : 'не удалось загрузить сообщения',
      );
    } finally {
      setLoadingMessages(false);
    }
  }, [session?.user.id]);

  const loadPinnedMessages = useCallback(async (conversationId: string) => {
    setPinnedMessages([]);
    const { data: pins, error: pinError } = await supabase
      .from('conversation_pins')
      .select('message_id, pinned_at')
      .eq('conversation_id', conversationId)
      .order('pinned_at', { ascending: false })
      .limit(10);

    if (pinError) {
      setPinnedMessages([]);
      setNotice(`закрепы пока не настроены: ${pinError.message}`);
      return;
    }

    const pinRows = pins ?? [];
    if (!pinRows.length) {
      setPinnedMessages([]);
      return;
    }

    const { data: rows, error: messageError } = await supabase
      .from('messages')
      .select('id, conversation_id, sender_id, content, message_type, created_at, deleted_at, media_path, mime_type, file_size, duration_seconds')
      .in('id', pinRows.map((pin: { message_id: string }) => pin.message_id))
      .is('deleted_at', null);

    if (messageError) {
      setNotice(`не удалось загрузить закреплённые сообщения: ${messageError.message}`);
      return;
    }

    const messageMap = new Map<string, Message>((((rows ?? []) as Message[]).map((message) => [message.id, message] as [string, Message])));
    setPinnedMessages(pinRows
      .map((pin: { message_id: string; pinned_at: string }) => {
        const message = messageMap.get(pin.message_id);
        return message ? { ...message, pinned_at: pin.pinned_at } : null;
      })
      .filter((message: PinnedMessage | null): message is PinnedMessage => Boolean(message)));
  }, []);

  // Load account data after login.
  useEffect(() => {
    if (!session) {
      setMyProfile(null);
      setChats([]);
      setMessages([]);
      setPinnedMessages([]);
      setSelectedChatId(null);
      setMobileChatOpen(false);
      setSidebarGroups([]);
      setSidebarChannels([]);
      setBlockedUserIds([]);
      setBlockedProfiles([]);
      setStoryItems([]);
      setAvatarFile(null);
      setAvatarPreview(null);
      return;
    }

    if (!deviceReady) return;

    void loadMyProfile(session.user.id);
    void loadChats(session.user.id);
    void loadSidebarCommunities(session.user.id);
    void loadBlockedUsers(session.user.id).catch((error) => {
      setNotice(makeError(error, 'не удалось загрузить личный список блокировок'));
    });
    void cleanupExpiredOwnStories(session.user.id)
      .catch((error) => console.warn('expired story cleanup:', makeError(error, 'cleanup failed')))
      .then(() => loadStories())
      .catch((error) => setNotice(makeError(error, 'не удалось загрузить истории')));
  }, [session, deviceReady, loadMyProfile, loadChats, loadSidebarCommunities, loadBlockedUsers, cleanupExpiredOwnStories, loadStories]);

  // When this device reconnects, sync recent incoming messages as delivered even
  // if the recipient has not opened each conversation yet.
  useEffect(() => {
    if (!session || !deviceReady) return;
    let active = true;

    const syncRecentDeliveries = async () => {
      const { data: memberships, error: membershipError } = await supabase
        .from('conversation_members')
        .select('conversation_id')
        .eq('user_id', session.user.id);
      if (membershipError) {
        console.warn('Rhythm delivery sync could not load conversations:', membershipError.message);
        return;
      }

      const conversationIds = [...new Set((memberships ?? []).map((row) => row.conversation_id as string))];
      for (let offset = 0; offset < conversationIds.length && active; offset += 30) {
        const batch = conversationIds.slice(offset, offset + 30);
        const { data: incoming, error } = await supabase
          .from('messages')
          .select('id, conversation_id, sender_id')
          .in('conversation_id', batch)
          .neq('sender_id', session.user.id)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(500);
        if (error) {
          console.warn('Rhythm delivery sync could not load messages:', error.message);
          continue;
        }

        const byConversation = new Map<string, string[]>();
        for (const message of incoming ?? []) {
          const ids = byConversation.get(message.conversation_id) ?? [];
          ids.push(message.id);
          byConversation.set(message.conversation_id, ids);
        }
        for (const [conversationId, ids] of byConversation) {
          if (!active) break;
          await markMessagesReceived(conversationId, ids, false);
        }
      }
    };

    void syncRecentDeliveries();
    return () => { active = false; };
  }, [session?.user.id, deviceReady]);

  // Keep stories fresh while the app remains open and remove this user's expired uploads.
  useEffect(() => {
    if (!session || !deviceReady) return;
    const refreshStories = () => {
      void cleanupExpiredOwnStories(session.user.id)
        .catch((error) => console.warn('expired story cleanup:', makeError(error, 'cleanup failed')))
        .then(() => loadStories())
        .catch((error) => setNotice(makeError(error, 'не удалось обновить истории')));
    };
    const channel = supabase
      .channel(`rhythm-stories-${session.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stories' }, () => {
        void loadStories();
      })
      .subscribe();
    const refresh = window.setInterval(refreshStories, 60_000);
    return () => {
      window.clearInterval(refresh);
      void supabase.removeChannel(channel);
    };
  }, [session, deviceReady, cleanupExpiredOwnStories, loadStories]);

  // Subscribe to other users even when this account hides its own online status.
  // Privacy controls whether we publish our presence, not whether we can see theirs.
  useEffect(() => {
    if (!session || !deviceReady) {
      setOnlineUserIds([]);
      return;
    }
    const channel = supabase.channel('rhythm-online-presence', {
      config: { presence: { key: session.user.id } },
    });
    const syncPresence = () => {
      const state = channel.presenceState() as Record<string, Array<{ user_id?: string }>>;
      const ids = Object.values(state).flat()
        .map((meta) => meta.user_id)
        .filter((id): id is string => Boolean(id));
      setOnlineUserIds([...new Set(ids)]);
    };
    channel.on('presence', { event: 'sync' }, syncPresence);
    channel.on('presence', { event: 'join' }, syncPresence);
    channel.on('presence', { event: 'leave' }, syncPresence);
    channel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED' && userSettings.show_online_status) {
        await channel.track({ user_id: session.user.id, online_at: new Date().toISOString() });
      }
      if (status === 'SUBSCRIBED') syncPresence();
    });
    return () => {
      void supabase.removeChannel(channel);
      setOnlineUserIds((current) => current.filter((id) => id !== session.user.id));
    };
  }, [session, deviceReady, userSettings.show_online_status]);

  // Persist a privacy-aware last-seen timestamp. Live online state still comes
  // from Realtime Presence; this row supplies the last-seen label after logout.
  useEffect(() => {
    if (!session || !deviceReady) return;
    const touchPresence = async (force = false) => {
      if (!force && document.visibilityState !== 'visible') return;
      const { error } = await supabase.from('user_presence').upsert({
        user_id: session.user.id,
        last_seen_at: new Date().toISOString(),
        show_online_status: userSettings.show_online_status,
      }, { onConflict: 'user_id' });
      if (error) console.warn('presence heartbeat:', error.message);
    };
    void touchPresence();
    const interval = window.setInterval(() => { void touchPresence(); }, 45_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void touchPresence();
      else void touchPresence(true);
    };
    const onPageHide = () => { void touchPresence(true); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [session?.user.id, deviceReady, userSettings.show_online_status]);

  // Load last-seen only for the open chat or currently viewed public profile.
  // RLS hides this timestamp when the other user disables online visibility.
  const lastSeenTargetsKey = [selectedChat?.partner?.id, viewedProfile?.id]
    .filter((value): value is string => Boolean(value))
    .filter((value, index, values) => values.indexOf(value) === index)
    .sort()
    .join('|');
  useEffect(() => {
    if (!session || !deviceReady || !lastSeenTargetsKey) return;
    let active = true;
    const ids = lastSeenTargetsKey.split('|');
    const loadLastSeen = async () => {
      const { data, error } = await supabase.from('user_presence')
        .select('user_id, last_seen_at')
        .in('user_id', ids);
      if (!active) return;
      if (error) {
        console.warn('last-seen lookup:', error.message);
        return;
      }
      const visible = new Map((data ?? []).map((row) => [row.user_id, row.last_seen_at]));
      setLastSeenByUser((current) => {
        const next = { ...current };
        for (const id of ids) {
          const value = visible.get(id);
          if (value) next[id] = value;
          else delete next[id];
        }
        return next;
      });
    };
    void loadLastSeen();
    const interval = window.setInterval(() => { void loadLastSeen(); }, 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [session?.user.id, deviceReady, lastSeenTargetsKey]);

  // Listen for incoming messages in every conversation visible to this account.
  useEffect(() => {
    if (!session || !deviceReady) return;
    const channel = supabase
      .channel(`rhythm-incoming-notifications-${session.user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
        const message = payload.new as Message;
        if (!message || message.sender_id === session.user.id || message.deleted_at) return;

        const isMobileLayout = typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches;
        const isConversationOpen = activePage === 'chats'
          && selectedChatId === message.conversation_id
          && (!isMobileLayout || mobileChatOpen)
          && typeof document !== 'undefined'
          && document.visibilityState === 'visible';
        void markMessagesReceived(
          message.conversation_id,
          [message.id],
          isConversationOpen,
        );

        if (!userSettings.notifications_enabled) return;
        const chat = chats.find((item) => item.id === message.conversation_id);
        const senderName = chat ? displayName(chat.partner) : 'новое сообщение';
        const body = message.message_type === 'text'
          ? (message.content || 'сообщение')
          : message.message_type === 'voice' ? 'голосовое сообщение'
            : message.message_type === 'video_note' ? 'видеокружок'
              : message.mime_type === 'image/gif' ? 'GIF' : 'вложение';
        playIncomingMessageSound();
        setNotice(`${senderName}: ${body}`);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const notification = new Notification(senderName, { body, tag: `rhythm-${message.id}` });
          notification.onclick = () => {
            window.focus();
            setActivePage('chats');
            setSelectedChatId(message.conversation_id);
            setMobileChatOpen(true);
            notification.close();
          };
        }
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [session, deviceReady, chats, notificationSoundEnabled, userSettings.notifications_enabled, activePage, selectedChatId, mobileChatOpen]);

  // Each direct conversation has a lightweight broadcast channel for typing previews.
  useEffect(() => {
    if (!session || !deviceReady || !directChatIdsKey) {
      setTypingConversations({});
      return;
    }

    const conversationIds = directChatIdsKey.split('|').filter(Boolean);
    const channels = new Map<string, any>();
    for (const conversationId of conversationIds) {
      const channel = supabase
        .channel(`rhythm-typing-${conversationId}`, { config: { broadcast: { self: false } } })
        .on('broadcast', { event: 'typing' }, ({ payload }) => {
          const typingPayload = payload as { user_id?: string; is_typing?: boolean };
          if (!typingPayload?.user_id || typingPayload.user_id === session.user.id) return;

          const isTyping = Boolean(typingPayload.is_typing);
          setTypingConversations((current) => ({ ...current, [conversationId]: isTyping }));
          const previousTimer = typingExpiryTimersRef.current.get(conversationId);
          if (previousTimer) clearTimeout(previousTimer);
          if (isTyping) {
            const timer = setTimeout(() => {
              setTypingConversations((current) => ({ ...current, [conversationId]: false }));
              typingExpiryTimersRef.current.delete(conversationId);
            }, 4200);
            typingExpiryTimersRef.current.set(conversationId, timer);
          } else {
            typingExpiryTimersRef.current.delete(conversationId);
          }
        })
        .subscribe();
      channels.set(conversationId, channel);
    }

    typingChannelsRef.current = channels;
    return () => {
      for (const [conversationId, channel] of channels) {
        const timer = typingTimersRef.current.get(conversationId);
        if (timer) clearTimeout(timer);
        const expiry = typingExpiryTimersRef.current.get(conversationId);
        if (expiry) clearTimeout(expiry);
        void channel.send({
          type: 'broadcast',
          event: 'typing',
          payload: { user_id: session.user.id, is_typing: false },
        });
        void supabase.removeChannel(channel);
      }
      if (typingChannelsRef.current === channels) typingChannelsRef.current = new Map();
      setTypingConversations({});
    };
  }, [session?.user.id, deviceReady, directChatIdsKey]);

  function broadcastDirectTyping(conversationId: string, isTyping: boolean) {
    if (!session) return;
    const channel = typingChannelsRef.current.get(conversationId);
    if (!channel) return;
    void channel.send({
      type: 'broadcast',
      event: 'typing',
      payload: { user_id: session.user.id, is_typing: isTyping },
    });
  }

  function updateDirectDraft(value: string) {
    setDraft(value);
    if (!selectedChatId || !session) return;

    const existingTimer = typingTimersRef.current.get(selectedChatId);
    if (existingTimer) clearTimeout(existingTimer);
    typingTimersRef.current.delete(selectedChatId);

    if (!value.trim()) {
      broadcastDirectTyping(selectedChatId, false);
      typingLastSentRef.current.delete(selectedChatId);
      return;
    }

    const now = Date.now();
    const lastSent = typingLastSentRef.current.get(selectedChatId) ?? 0;
    if (now - lastSent > 850) {
      broadcastDirectTyping(selectedChatId, true);
      typingLastSentRef.current.set(selectedChatId, now);
    }

    const stopTimer = setTimeout(() => {
      broadcastDirectTyping(selectedChatId, false);
      typingTimersRef.current.delete(selectedChatId);
      typingLastSentRef.current.delete(selectedChatId);
    }, 1900);
    typingTimersRef.current.set(selectedChatId, stopTimer);
  }

  // Realtime updates for the selected conversation.
  useEffect(() => {
    if (!session || !deviceReady || !selectedChatId) {
      setMessages([]);
      setPinnedMessages([]);
      return;
    }

    const mobileLayout = typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches;
    const canMarkAsRead = activePage === 'chats'
      && (!mobileLayout || mobileChatOpen)
      && typeof document !== 'undefined'
      && document.visibilityState === 'visible';
    void loadMessages(selectedChatId, canMarkAsRead);
    void loadPinnedMessages(selectedChatId);

    const channel = supabase
      .channel(`rhythm-messages-${selectedChatId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${selectedChatId}`,
        },
        () => {
          const currentMobileLayout = typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches;
          const conversationIsVisible = activePage === 'chats'
            && (!currentMobileLayout || mobileChatOpen)
            && typeof document !== 'undefined'
            && document.visibilityState === 'visible';
          void loadMessages(selectedChatId, conversationIsVisible);
          void loadChats(session.user.id);
        },
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversation_pins',
          filter: `conversation_id=eq.${selectedChatId}`,
        },
        () => void loadPinnedMessages(selectedChatId),
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'message_receipts',
          filter: `conversation_id=eq.${selectedChatId}`,
        },
        () => {
          const currentUserId = session.user.id;
          void fetchMessageReceiptSummaries(selectedChatId, messagesRef.current, currentUserId)
            .then(setMessageReceiptStatuses)
            .catch((receiptError) => console.warn('Rhythm receipt refresh failed:', receiptError));
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [session, deviceReady, selectedChatId, activePage, mobileChatOpen, loadMessages, loadChats, loadPinnedMessages]);

  // If the user returns to an already-open chat, mark its visible incoming
  // messages as read instead of waiting for another realtime event.
  useEffect(() => {
    if (!session || !deviceReady || !selectedChatId) return;

    const markVisibleMessagesRead = () => {
      const mobileLayout = typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches;
      const isVisible = activePage === 'chats'
        && (!mobileLayout || mobileChatOpen)
        && typeof document !== 'undefined'
        && document.visibilityState === 'visible';
      if (!isVisible) return;

      const incomingIds = messagesRef.current
        .filter((message) => message.conversation_id === selectedChatId && message.sender_id !== session.user.id)
        .map((message) => message.id);
      void markMessagesReceived(selectedChatId, incomingIds, true);
    };

    document.addEventListener('visibilitychange', markVisibleMessagesRead);
    window.addEventListener('focus', markVisibleMessagesRead);
    markVisibleMessagesRead();
    return () => {
      document.removeEventListener('visibilitychange', markVisibleMessagesRead);
      window.removeEventListener('focus', markVisibleMessagesRead);
    };
  }, [session?.user.id, deviceReady, selectedChatId, activePage, mobileChatOpen]);

  // Realtime updates for conversation membership.
  useEffect(() => {
    if (!session || !deviceReady) return;

    const channel = supabase
      .channel(`rhythm-members-${session.user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversation_members',
          filter: `user_id=eq.${session.user.id}`,
        },
        () => {
          void loadChats(session.user.id);
          void loadSidebarCommunities(session.user.id);
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [session, deviceReady, loadChats, loadSidebarCommunities]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Registration and login.
  async function handleAuthSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthMessage('');

    try {
      if (authMode === 'register') {
        const cleanUsername = authUsername.trim().toLowerCase();
        if (!/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
          throw new Error(
            'username должен содержать 3–24 символа: латинские буквы, цифры или _',
          );
        }

        const { data: usernameAvailable, error: usernameCheckError } = await supabase.rpc(
          'is_username_available',
          { p_username: cleanUsername },
        );
        if (usernameCheckError) throw usernameCheckError;
        if (!usernameAvailable) throw new Error('username_taken');

        const { data, error } = await supabase.auth.signUp({
          email: authEmail.trim(),
          password: authPassword,
          options: { data: { username: cleanUsername } },
        });

        if (error) throw error;
        setAuthMessage(
          data.session
            ? 'аккаунт создан. добро пожаловать в rhythm.'
            : 'проверь почту и подтверди адрес, чтобы войти.',
        );
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: authEmail.trim(),
          password: authPassword,
        });
        if (error) throw error;
        setAuthMessage('вход выполнен.');
      }
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : 'ошибка авторизации';
      const lowerMessage = rawMessage.toLowerCase();
      setAuthMessage(
        lowerMessage.includes('username_taken')
          ? 'этот username уже занят. выбери другой.'
          : lowerMessage.includes('username_invalid')
            ? 'username может содержать только латинские буквы, цифры и нижнее подчёркивание.'
            : rawMessage,
      );
    } finally {
      setAuthBusy(false);
    }
  }

  // Search users by username.
  const searchUsers = useCallback(async () => {
    const requestId = ++searchRequestRef.current;
    const term = searchTerm.trim().replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');

    if (term.length < 2 || !session) {
      setSearchResults([]);
      setSearchBusy(false);
      return;
    }

    setSearchBusy(true);
    setNotice('');

    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, username, display_name, bio, avatar_url')
        .ilike('username', `${term}%`)
        .neq('id', session.user.id)
        .limit(15);

      if (error) throw error;
      if (requestId === searchRequestRef.current) setSearchResults((data ?? []) as Profile[]);
    } catch (error) {
      if (requestId === searchRequestRef.current) {
        setSearchResults([]);
        setNotice(
          error instanceof Error
            ? `ошибка поиска: ${error.message}`
            : 'не удалось выполнить поиск',
        );
      }
    } finally {
      if (requestId === searchRequestRef.current) setSearchBusy(false);
    }
  }, [searchTerm, session?.user.id]);

  // Search updates while typing, so mobile users do not have to rely on Enter.
  useEffect(() => {
    const effectRequestId = ++searchRequestRef.current;
    if (activePage !== 'search') return;

    const normalizedTerm = searchTerm.trim().replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (normalizedTerm.length < 2) {
      setSearchResults([]);
      setSearchBusy(false);
      return;
    }

    const timer = window.setTimeout(() => {
      void searchUsers();
    }, 320);
    return () => {
      window.clearTimeout(timer);
      if (searchRequestRef.current === effectRequestId) searchRequestRef.current += 1;
    };
  }, [activePage, searchTerm, searchUsers]);

  async function toggleChatNotifications() {
    const nextEnabled = !userSettings.notifications_enabled;
    if (nextEnabled) await enableNotifications();
    await saveUserSetting('notifications_enabled', nextEnabled);
    setShowChatActionsMenu(false);
  }

  function openPublicProfile(profile: Profile) {
    setViewedProfile(profile);
  }

  function navigateFromQuickMenu(page: Page) {
    setActivePage(page);
    setMobileChatOpen(false);
    setShowQuickMenu(false);
    if (page === 'profile') setProfileMessage('');
  }

  // Create or open a direct conversation.
  async function openDirectChat(profile: Profile) {
    if (!session) return;
    setNotice('');

    const { data, error } = await supabase.rpc(
      'create_direct_conversation',
      { other_user: profile.id },
    );

    if (error) {
      setNotice(`не удалось открыть диалог: ${error.message}`);
      return;
    }

    const conversationId = data as string;
    setActivePage('chats');
    setSelectedChatId(conversationId);
    setMobileChatOpen(true);
    setSearchTerm('');
    setSearchResults([]);

    await loadChats(session.user.id);
    setSelectedChatId(conversationId);
    await loadMessages(conversationId);
  }

  // Toggle a personal block for the selected direct-chat partner.
  async function toggleSelectedUserBlock() {
    if (!selectedChat || privacyBusy) return;
    setPrivacyBusy(true);
    setNotice('');
    const isBlocked = blockedUserIds.includes(selectedChat.partner.id);
    const { error } = await supabase.rpc(
      isBlocked ? 'unblock_user' : 'block_user',
      { p_other_user: selectedChat.partner.id },
    );
    if (error) {
      setNotice(`не удалось ${isBlocked ? 'разблокировать' : 'заблокировать'} пользователя: ${error.message}`);
    } else {
      await loadBlockedUsers(session!.user.id);
      setNotice(isBlocked
        ? 'пользователь разблокирован только в твоём аккаунте'
        : 'пользователь заблокирован только в твоём аккаунте');
    }
    setPrivacyBusy(false);
  }

  async function unblockUser(userId: string) {
    if (privacyBusy) return;
    setPrivacyBusy(true);
    const { error } = await supabase.rpc('unblock_user', { p_other_user: userId });
    if (error) {
      setProfileMessage(`не удалось разблокировать пользователя: ${error.message}`);
    } else {
      await loadBlockedUsers(session!.user.id);
      setProfileMessage('пользователь разблокирован');
    }
    setPrivacyBusy(false);
  }

  // Remove only this account from a direct conversation. The other participant keeps their copy.
  async function deleteSelectedChat() {
    if (!selectedChatId || chatActionBusy) return;
    if (!window.confirm('удалить этот чат только у себя? у собеседника переписка останется.')) return;
    setChatActionBusy(true);
    const { error } = await supabase.rpc('delete_conversation_for_me', {
      p_conversation_id: selectedChatId,
    });
    if (error) {
      setNotice(`не удалось удалить чат: ${error.message}`);
    } else {
      setSelectedChatId(null);
      setMessages([]);
      setPinnedMessages([]);
      setMobileChatOpen(false);
      await loadChats(session!.user.id);
      setNotice('чат удалён из твоего списка');
    }
    setChatActionBusy(false);
  }

  function handleStoryFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    if (!file) return;
    const allowed = [
      'image/jpeg', 'image/png', 'image/webp', 'image/gif',
      'video/mp4', 'video/webm',
    ];
    if (!allowed.includes(file.type)) {
      setNotice('для истории выбери JPG, PNG, WEBP, GIF, MP4 или WEBM');
      event.target.value = '';
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setNotice('файл истории не должен превышать 100 МБ');
      event.target.value = '';
      return;
    }
    setStoryFile(file);
  }

  async function getStoryVideoDuration(file: File): Promise<number> {
    const url = URL.createObjectURL(file);
    try {
      return await new Promise<number>((resolve, reject) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.onloadedmetadata = () => {
          const duration = video.duration;
          URL.revokeObjectURL(url);
          if (!Number.isFinite(duration) || duration <= 0 || duration > 60) {
            reject(new Error('видео для истории должно длиться не более 60 секунд'));
          } else {
            resolve(Math.max(1, Math.ceil(duration)));
          }
        };
        video.onerror = () => {
          URL.revokeObjectURL(url);
          reject(new Error('не удалось прочитать видео'));
        };
        video.src = url;
      });
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  async function publishStory() {
    if (!session || !storyFile || storyBusy) return;
    setStoryBusy(true);
    setNotice('');
    let uploadedPath: string | null = null;
    try {
      const isVideo = storyFile.type.startsWith('video/');
      const durationSeconds = isVideo ? await getStoryVideoDuration(storyFile) : null;
      const extension = storyFile.name.split('.').pop()?.toLowerCase() || (isVideo ? 'mp4' : 'jpg');
      const fileId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const path = `${session.user.id}/${fileId}.${extension}`;

      const { error: uploadError } = await supabase.storage
        .from('story-media')
        .upload(path, storyFile, {
          contentType: storyFile.type,
          cacheControl: '3600',
          upsert: false,
        });
      if (uploadError) throw uploadError;
      uploadedPath = path;

      const { error: insertError } = await supabase.from('stories').insert({
        user_id: session.user.id,
        media_type: isVideo ? 'video' : 'image',
        media_path: path,
        caption: storyCaption.trim(),
        duration_seconds: durationSeconds,
        duration_hours: storyDurationHours,
      });
      if (insertError) throw insertError;

      setStoryComposerOpen(false);
      setStoryFile(null);
      setStoryCaption('');
      setStoryDurationHours(24);
      if (storyFileRef.current) storyFileRef.current.value = '';
      await loadStories();
      setNotice(`история опубликована и исчезнет через ${storyDurationHours === 24 ? '24 часа' : '48 часов'}`);
    } catch (error) {
      if (uploadedPath) {
        await supabase.storage.from('story-media').remove([uploadedPath]);
      }
      setNotice(makeError(error, 'не удалось опубликовать историю'));
    } finally {
      setStoryBusy(false);
    }
  }

  async function openStory(story: StoryEntry) {
    setStoryViewer(story);
    const { error } = await supabase.from('story_views').insert({
      story_id: story.id,
      viewer_id: session!.user.id,
    });
    // A duplicate view is expected if the same account opens the story again.
    if (error && error.code !== '23505') {
      console.warn('story view:', error.message);
    }
  }

  async function deleteOwnStory(story: StoryEntry) {
    if (!session || story.user_id !== session.user.id) return;
    if (!window.confirm('удалить эту историю?')) return;
    const { error: rowError } = await supabase
      .from('stories')
      .delete()
      .eq('id', story.id)
      .eq('user_id', session.user.id);
    if (rowError) {
      setNotice(`не удалось удалить историю: ${rowError.message}`);
      return;
    }
    await supabase.storage.from('story-media').remove([story.media_path]);
    setStoryViewer(null);
    await loadStories();
  }

  // Change username through the protected database function.
  async function saveUsername() {
    const username = editUsername.trim().toLowerCase();

    if (!/^[a-z0-9_]{3,24}$/.test(username)) {
      setProfileMessage(
        'username: 3–24 символа, только латинские буквы, цифры и _',
      );
      return;
    }

    if (!session || !myProfile) return;
    if (username === myProfile.username) {
      setProfileMessage('этот username уже установлен');
      return;
    }

    setProfileBusy(true);
    setProfileMessage('');

    try {
      const { data, error } = await supabase.rpc('change_username', {
        p_new_username: username,
      });

      if (error) {
        const message = error.message.toLowerCase();
        if (message.includes('username_taken')) {
          throw new Error('этот username уже занят');
        }
        if (message.includes('invalid_username')) {
          throw new Error('неподходящий формат username');
        }
        throw new Error(error.message);
      }

      await loadMyProfile(session.user.id);
      setProfileMessage(
        `username успешно изменён на @${String(data ?? username)}`,
      );
    } catch (error) {
      setProfileMessage(
        error instanceof Error ? error.message : 'не удалось изменить username',
      );
    } finally {
      setProfileBusy(false);
    }
  }

  // Change the display name.
  async function saveDisplayName() {
    const value = editDisplayName.trim();

    if (!value || value.length > 50) {
      setProfileMessage('имя должно содержать от 1 до 50 символов');
      return;
    }

    if (!session || !myProfile) return;
    if (value === myProfile.display_name) {
      setProfileMessage('это имя уже установлено');
      return;
    }

    setProfileBusy(true);
    setProfileMessage('');

    try {
      const { error } = await supabase
        .from('profiles')
        .update({ display_name: value, updated_at: new Date().toISOString() })
        .eq('id', session.user.id);

      if (error) throw error;

      setMyProfile((current) =>
        current ? { ...current, display_name: value } : current,
      );
      setProfileMessage('отображаемое имя успешно изменено');
    } catch (error) {
      setProfileMessage(
        error instanceof Error
          ? error.message
          : 'не удалось изменить отображаемое имя',
      );
    } finally {
      setProfileBusy(false);
    }
  }

  // Save profile biography.
  async function saveBio() {
    const value = editBio.trim();

    if (value.length > 160) {
      setProfileMessage('bio не может быть длиннее 160 символов');
      return;
    }

    if (!session || !myProfile) return;

    setProfileBusy(true);
    setProfileMessage('');

    try {
      const { error } = await supabase
        .from('profiles')
        .update({ bio: value, updated_at: new Date().toISOString() })
        .eq('id', session.user.id);

      if (error) throw error;

      setMyProfile((current) =>
        current ? { ...current, bio: value } : current,
      );
      setProfileMessage('описание профиля сохранено');
    } catch (error) {
      setProfileMessage(
        error instanceof Error ? error.message : 'не удалось сохранить bio',
      );
    } finally {
      setProfileBusy(false);
    }
  }

  // Select and preview an avatar image.
  function handleAvatarSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setProfileMessage('выбери изображение в формате JPG, PNG или WEBP');
      event.target.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setProfileMessage('размер изображения не должен превышать 5 МБ');
      event.target.value = '';
      return;
    }

    setProfileMessage('');
    setAvatarFile(file);
    setAvatarPreview(URL.createObjectURL(file));
    setAvatarZoom(1);
  }

  // Upload the cropped avatar and update the user's profile.
  async function saveAvatar() {
    if (!session || !myProfile || !avatarFile) return;

    setProfileBusy(true);
    setProfileMessage('подготавливаем изображение...');

    let uploadedPath: string | null = null;

    try {
      const imageBlob = await makeSquareAvatar(avatarFile, avatarZoom);
      const uniqueName =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const path = `${session.user.id}/${uniqueName}.webp`;

      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(path, imageBlob, {
          contentType: 'image/webp',
          cacheControl: '3600',
          upsert: false,
        });

      if (uploadError) throw uploadError;
      uploadedPath = path;

      const { error: updateError } = await supabase
        .from('profiles')
        .update({ avatar_url: path, updated_at: new Date().toISOString() })
        .eq('id', session.user.id);

      if (updateError) throw updateError;

      const oldPath = avatarObjectPath(myProfile.avatar_url);
      setMyProfile((current) =>
        current ? { ...current, avatar_url: path } : current,
      );
      setAvatarFile(null);
      setAvatarPreview(null);
      setAvatarZoom(1);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
      setProfileMessage('аватар успешно обновлён');

      if (oldPath && oldPath.startsWith(`${session.user.id}/`) && oldPath !== path) {
        const { error: deleteError } = await supabase.storage
          .from('avatars')
          .remove([oldPath]);

        if (deleteError) {
          setProfileMessage(
            'аватар обновлён, но предыдущий файл не удалось удалить из хранилища',
          );
        }
      }
    } catch (error) {
      if (uploadedPath) {
        await supabase.storage.from('avatars').remove([uploadedPath]);
      }
      setProfileMessage(
        error instanceof Error
          ? `не удалось сохранить аватар: ${error.message}`
          : 'не удалось сохранить аватар',
      );
    } finally {
      setProfileBusy(false);
    }
  }

  // Cancel the current avatar selection.
  function cancelAvatarSelection() {
    setAvatarFile(null);
    setAvatarPreview(null);
    setAvatarZoom(1);
    if (avatarInputRef.current) avatarInputRef.current.value = '';
  }

  // Remove the current avatar from the profile and storage.
  async function removeAvatar() {
    if (!session || !myProfile?.avatar_url) return;

    setProfileBusy(true);
    setProfileMessage('');

    try {
      const oldPath = avatarObjectPath(myProfile.avatar_url);
      const { error: updateError } = await supabase
        .from('profiles')
        .update({ avatar_url: null, updated_at: new Date().toISOString() })
        .eq('id', session.user.id);

      if (updateError) throw updateError;

      setMyProfile((current) =>
        current ? { ...current, avatar_url: null } : current,
      );
      cancelAvatarSelection();
      setProfileMessage('аватар удалён из профиля');

      if (oldPath && oldPath.startsWith(`${session.user.id}/`)) {
        const { error: deleteError } = await supabase.storage
          .from('avatars')
          .remove([oldPath]);

        if (deleteError) {
          setProfileMessage(
            'аватар удалён из профиля, но файл в хранилище удалить не удалось',
          );
        }
      }
    } catch (error) {
      setProfileMessage(
        error instanceof Error
          ? `не удалось удалить аватар: ${error.message}`
          : 'не удалось удалить аватар',
      );
    } finally {
      setProfileBusy(false);
    }
  }

  async function toggleMessagePin(message: Message) {
    if (!session || !selectedChatId || pinBusyId) return;
    setPinBusyId(message.id);
    setNotice('');

    const alreadyPinned = pinnedMessages.some((item) => item.id === message.id);
    const request = alreadyPinned
      ? supabase.from('conversation_pins').delete()
          .eq('conversation_id', selectedChatId)
          .eq('message_id', message.id)
      : supabase.from('conversation_pins').insert({
          conversation_id: selectedChatId,
          message_id: message.id,
          pinned_by: session.user.id,
        });

    const { error } = await request;
    if (error) {
      setNotice(`не удалось ${alreadyPinned ? 'открепить' : 'закрепить'} сообщение: ${error.message}`);
    } else {
      await loadPinnedMessages(selectedChatId);
    }
    setPinBusyId(null);
  }

  async function deleteDirectMessage(message: Message) {
    if (!session || !selectedChatId || messageDeleteBusyId) return;
    if (message.sender_id !== session.user.id) return;
    if (!window.confirm('удалить это сообщение у всех участников диалога?')) return;
    setMessageDeleteBusyId(message.id);
    const { error } = await supabase.from('messages')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', message.id)
      .eq('conversation_id', selectedChatId)
      .eq('sender_id', session.user.id)
      .is('deleted_at', null);
    if (error) {
      setNotice(`не удалось удалить сообщение: ${error.message}`);
    } else {
      setMessages((current) => current.filter((item) => item.id !== message.id));
      setPinnedMessages((current) => current.filter((item) => item.id !== message.id));
      setNotice('сообщение удалено у участников диалога');
      void loadPinnedMessages(selectedChatId);
    }
    setMessageDeleteBusyId(null);
  }

  function openCommunity(target: CommunityTarget) {
    setCommunityTarget(target);
    setActivePage('community');
    setMobileChatOpen(false);
    setShowAddChatMenu(false);
  }

  function handleAddChoice(choice: 'direct' | 'group' | 'channel') {
    setShowAddChatMenu(false);
    if (choice === 'direct') {
      setSearchTerm('');
      setSearchResults([]);
      setActivePage('search');
      setMobileChatOpen(false);
      return;
    }
    openCommunity({ section: choice === 'group' ? 'groups' : 'channels' });
  }

  // Send a text message.
  async function sendMessage() {
    const content = draft.trim();
    if (!content || !session || !selectedChatId || sendBusy) return;
    if (selectedChatBlocked) {
      setNotice('сначала разблокируй пользователя, чтобы отправлять сообщения');
      return;
    }

    setSendBusy(true);
    setNotice('');

    const { error } = await supabase.from('messages').insert({
      conversation_id: selectedChatId,
      sender_id: session.user.id,
      message_type: 'text',
      content,
    });

    if (error) {
      setNotice(`сообщение не отправлено: ${error.message}`);
    } else {
      setDraft('');
      broadcastDirectTyping(selectedChatId, false);
      const typingTimer = typingTimersRef.current.get(selectedChatId);
      if (typingTimer) clearTimeout(typingTimer);
      typingTimersRef.current.delete(selectedChatId);
      typingLastSentRef.current.delete(selectedChatId);
      await loadMessages(selectedChatId);
      await loadChats(session.user.id);
    }

    setSendBusy(false);
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  }

  // Logout.
  async function handleLogout() {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) setNotice(error.message);
    else {
      setActivePage('chats');
      setMobileChatOpen(false);
      setProfileMessage('');
    }
  }

  // Login / registration screen.
  if (!session) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="brand">rhythm<span>.</span></div>
          <div className="auth-label">BETA VERSION</div>
          <h1>{authMode === 'login' ? 'с возвращением' : 'создай аккаунт'}</h1>
          <p className="auth-description">
            {authMode === 'login'
              ? 'войдите, чтобы продолжить общение'
              : 'создай свой аккаунт в rhythm'}
          </p>

          <form onSubmit={handleAuthSubmit} className="auth-form">
            {authMode === 'register' && (
              <label>
                username
                <input
                  value={authUsername}
                  onChange={(event) => setAuthUsername(event.target.value)}
                  placeholder="например, demyan"
                  minLength={3}
                  maxLength={24}
                  required
                />
              </label>
            )}

            <label>
              электронная почта
              <input
                type="email"
                value={authEmail}
                onChange={(event) => setAuthEmail(event.target.value)}
                placeholder="name@example.com"
                autoComplete="email"
                required
              />
            </label>

            <label>
              пароль
              <input
                type="password"
                value={authPassword}
                onChange={(event) => setAuthPassword(event.target.value)}
                placeholder="не менее 6 символов"
                autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                minLength={6}
                required
              />
            </label>

            <button className="primary-button" disabled={authBusy}>
              {authBusy
                ? 'подождите...'
                : authMode === 'login'
                  ? 'войти'
                  : 'зарегистрироваться'}
            </button>
          </form>

          {authMessage && <div className="notice">{authMessage}</div>}

          <div className="auth-switch">
            {authMode === 'login' ? 'ещё нет аккаунта?' : 'уже есть аккаунт?'}
            <button
              type="button"
              onClick={() => {
                setAuthMode(authMode === 'login' ? 'register' : 'login');
                setAuthMessage('');
              }}
            >
              {authMode === 'login' ? 'создать' : 'войти'}
            </button>
          </div>
        </section>
      </main>
    );
  }

  // A verified email code is required before the application unlocks on a new device.
  if (session && !deviceReady) {
    return (
      <main className="auth-page device-auth-page">
        <section className="auth-card device-auth-card">
          <div className="brand">rhythm<span>.</span></div>
          <div className="auth-label">ЗАЩИТА АККАУНТА</div>
          <h1>{deviceBanned ? 'аккаунт заблокирован' : deviceChecking ? 'проверяем устройство' : 'подтверди новое устройство'}</h1>
          <p className="auth-description">{deviceMessage || 'для продолжения нужен код из письма, привязанного к аккаунту.'}</p>
          {!deviceBanned && deviceCloudPasswordRequired ? (
            <form className="auth-form" onSubmit={(event) => void verifyDeviceCloudPassword(event)}>
              <label>
                облачный пароль
                <input
                  type="password"
                  value={deviceCloudPassword}
                  onChange={(event) => setDeviceCloudPassword(event.target.value)}
                  autoComplete="current-password"
                  placeholder="введи облачный пароль"
                  maxLength={128}
                  required
                />
              </label>
              <button className="primary-button" disabled={deviceChecking || !deviceCloudPassword}>
                {deviceChecking ? 'проверяем...' : 'подтвердить и войти'}
              </button>
              <button type="button" className="device-resend-button" disabled={deviceChecking} onClick={() => { setDeviceCloudPasswordRequired(false); setDeviceCloudPassword(''); setDeviceMessage('можно запросить новый код подтверждения.'); }}>
                вернуться к коду
              </button>
            </form>
          ) : !deviceBanned && deviceChallengeRequired ? (
            <form className="auth-form" onSubmit={(event) => void verifyNewDevice(event)}>
              <label>
                код из письма
                <input
                  value={deviceCode}
                  onChange={(event) => setDeviceCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  maxLength={6}
                  required
                />
              </label>
              <button className="primary-button" disabled={deviceChecking || deviceCode.length !== 6}>
                {deviceChecking ? 'проверяем...' : 'подтвердить устройство'}
              </button>
              <button type="button" className="device-resend-button" disabled={deviceChecking} onClick={() => void resendDeviceCode()}>
                отправить код повторно
              </button>
            </form>
          ) : !deviceBanned ? (
            <button type="button" className="primary-button" disabled={deviceChecking} onClick={() => void resendDeviceCode()}>
              {deviceChecking ? 'проверяем...' : 'повторить проверку'}
            </button>
          ) : null}
          <button type="button" className="device-logout-button" onClick={() => void handleLogout()}>выйти из аккаунта</button>
          {!deviceBanned && <div className="settings-hint">код действует 10 минут. для обычных пользователей устройство станет доверенным через 48 часов; у владельца и администратора после подтверждения проверки доступ открывается сразу.</div>}
        </section>
      </main>
    );
  }

  // Main messenger.
  return (
    <main className={`app-shell theme-${userSettings.theme} accent-${userSettings.accent_color} ${userSettings.new_year_effects_enabled ? 'winter-enabled' : ''}`} style={{ '--rhythm-message-font-size': `${userSettings.message_font_size}px`, '--rhythm-message-radius': `${userSettings.message_radius}px` } as CSSProperties}>
      <div
        className={`workspace ${activePage === 'profile' ? 'profile-open' : ''} ${activePage === 'settings' ? 'settings-open' : ''} ${activePage === 'community' ? 'community-open' : ''} ${mobileChatOpen ? 'mobile-chat' : ''}`}
      >
        <nav className="desktop-rail" aria-label="навигация rhythm">
          <div className="desktop-rail-mark">r.</div>
          <button type="button" className={activePage === 'chats' || activePage === 'community' ? 'active' : ''} onClick={() => { setActivePage('chats'); setMobileChatOpen(false); }} title="чаты"><span>▤</span><small>чаты</small></button>
          <button type="button" className={activePage === 'search' ? 'active' : ''} onClick={() => { setActivePage('search'); setMobileChatOpen(false); }} title="поиск"><span>⌕</span><small>поиск</small></button>
          <button type="button" className={activePage === 'profile' ? 'active' : ''} onClick={() => { setActivePage('profile'); setMobileChatOpen(false); }} title="профиль"><span>◉</span><small>профиль</small></button>
          <button type="button" className={activePage === 'settings' ? 'active' : ''} onClick={() => { setActivePage('settings'); setMobileChatOpen(false); }} title="настройки"><span>⚙</span><small>настройки</small></button>
        </nav>
        <aside className="sidebar">
          <div className="sidebar-header">
            <div className="brand">rhythm<span>.</span></div>
            <button type="button" className="mobile-profile-trigger" onClick={() => navigateFromQuickMenu('profile')} aria-label="открыть профиль" title="мой профиль">
              <Avatar profile={myProfile} online={onlineUserIds.includes(session.user.id)} />
            </button>
          </div>

          <div className="sidebar-title">
            <div>
              <h2>{activePage === 'search' ? 'поиск' : activePage === 'community' ? 'чаты и сообщества' : 'сообщения'}</h2>
              <p>
                {activePage === 'search'
                  ? 'найди человека по username'
                  : activePage === 'community'
                    ? 'группы и каналы'
                    : `${chats.length + sidebarGroups.length + sidebarChannels.length} диалогов и каналов`}
              </p>
            </div>
            <button
              className={`add-chat-trigger ${showAddChatMenu ? 'active' : ''}`}
              type="button"
              onClick={() => setShowAddChatMenu((value) => !value)}
              aria-label="добавить чат, группу или канал"
              aria-expanded={showAddChatMenu}
            >
              +
            </button>
            {showAddChatMenu && (
              <div className="add-chat-menu">
                <div className="add-chat-menu-title">создать</div>
                <button type="button" onClick={() => handleAddChoice('direct')}>
                  <span>↗</span><span><strong>личный чат</strong><small>найти пользователя</small></span>
                </button>
                <button type="button" onClick={() => handleAddChoice('group')}>
                  <span>♧</span><span><strong>группу</strong><small>общение с несколькими людьми</small></span>
                </button>
                <button type="button" onClick={() => handleAddChoice('channel')}>
                  <span>◈</span><span><strong>канал</strong><small>публикации и подписчики</small></span>
                </button>
              </div>
            )}
          </div>

          <div className="search-box">
            <span className="search-symbol">⌕</span>
            <input
              value={searchTerm}
              onFocus={() => {
                setActivePage('search');
                setMobileChatOpen(false);
              }}
              onChange={(event) => setSearchTerm(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void searchUsers();
              }}
              placeholder="поиск по username..."
            />
            <button
              className="search-action"
              type="button"
              onClick={() => {
                setActivePage('search');
                setMobileChatOpen(false);
                void searchUsers();
              }}
              aria-label="найти пользователя"
            >
              →
            </button>
          </div>

          <div className="stories-strip">
            <button
              className="story-add-item"
              type="button"
              onClick={() => {
                setStoryFile(null);
                setStoryCaption('');
                setStoryDurationHours(24);
                setStoryComposerOpen(true);
              }}
            >
              <span className="story-add-avatar">+</span>
              <small>моя история</small>
            </button>
            {storyItems.map((story) => (
              <button
                className="story-item"
                type="button"
                key={story.id}
                onClick={() => void openStory(story)}
                title={`история @${story.author.username}`}
              >
                <span className={`story-avatar-ring ${story.user_id === session.user.id ? 'own' : ''}`}>
                  <Avatar profile={story.author} online={onlineUserIds.includes(story.author.id)} />
                </span>
                <small>{story.user_id === session.user.id ? 'ты' : story.author.username}</small>
              </button>
            ))}
          </div>

          {activePage !== 'search' && (
            <div className="chat-filter-tabs" role="tablist" aria-label="фильтр чатов">
              {([['all', 'все'], ['personal', 'личные'], ['groups', 'группы'], ['channels', 'каналы']] as [ChatFilter, string][]).map(([filter, label]) => (
                <button key={filter} type="button" role="tab" aria-selected={chatFilter === filter} className={chatFilter === filter ? 'active' : ''} onClick={() => setChatFilter(filter)}>{label}</button>
              ))}
            </div>
          )}

          <div className="sidebar-list">
            {activePage === 'search' ? (
              <div className="search-results">
                {searchBusy ? (
                  <div className="empty-list">ищем пользователей...</div>
                ) : searchResults.length > 0 ? (
                  searchResults.map((profile) => (
                    <div className="search-result" key={profile.id}>
                      <button
                        className="search-profile-hit"
                        type="button"
                        onClick={() => openPublicProfile(profile)}
                        aria-label={`открыть профиль ${displayName(profile)}`}
                      >
                        <Avatar profile={profile} online={onlineUserIds.includes(profile.id)} />
                        <span className="person-text">
                          <strong>{displayName(profile)}</strong>
                          <small>@{profile.username}</small>
                        </span>
                      </button>
                      <button
                        className="search-message-button"
                        type="button"
                        onClick={() => void openDirectChat(profile)}
                        aria-label={`написать ${displayName(profile)}`}
                        title="открыть личный чат"
                      >
                        <span className="person-add">↗</span>
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="empty-list">
                    <div className="empty-icon">⌕</div>
                    <strong>найди собеседника</strong>
                    <span>начни вводить username. результаты появятся здесь</span>
                  </div>
                )}
              </div>
            ) : (
              <>
                {(chatFilter === 'all' || chatFilter === 'personal') && chats.length > 0 && (
                  <>
                    <div className="sidebar-section-label">личные чаты</div>
                    {chats.map((chat) => (
                      <button
                        className={`chat-list-item ${activePage === 'chats' && selectedChatId === chat.id ? 'selected' : ''}`}
                        key={chat.id}
                        type="button"
                        onClick={() => {
                          setSelectedChatId(chat.id);
                          setActivePage('chats');
                          setMobileChatOpen(true);
                        }}
                      >
                        <Avatar profile={chat.partner} online={onlineUserIds.includes(chat.partner.id)} />
                        <span className="chat-list-text">
                          <strong>{displayName(chat.partner)}</strong>
                          <small className={typingConversations[chat.id] ? 'chat-preview-typing' : undefined}>
                            {typingConversations[chat.id]
                              ? 'печатает...'
                              : chat.lastMessage
                                ? chat.lastMessage.message_type === 'text'
                                  ? chat.lastMessage.content
                                  : chat.lastMessage.message_type === 'voice'
                                    ? 'голосовое сообщение'
                                    : chat.lastMessage.message_type === 'video_note'
                                      ? 'видеокружок'
                                      : chat.lastMessage.mime_type === 'image/gif'
                                        ? 'GIF'
                                        : 'вложение'
                                : `@${chat.partner.username}`}
                          </small>
                        </span>
                        <span className="chat-time">{formatTime(chat.lastMessage?.created_at)}</span>
                      </button>
                    ))}
                  </>
                )}

                {(chatFilter === 'all' || chatFilter === 'groups') && sidebarGroups.length > 0 && (
                  <>
                    <div className="sidebar-section-label">группы</div>
                    {sidebarGroups.map((group) => (
                      <button
                        className={`chat-list-item community-list-item ${activePage === 'community' && communityTarget.groupId === group.id ? 'selected' : ''}`}
                        key={group.id}
                        type="button"
                        onClick={() => openCommunity({ section: 'groups', groupId: group.id })}
                      >
                        <span className="community-list-avatar">♧</span>
                        <span className="chat-list-text">
                          <strong>{group.title}</strong>
                          <small>{group.memberCount} участников</small>
                        </span>
                      </button>
                    ))}
                  </>
                )}

                {(chatFilter === 'all' || chatFilter === 'channels') && sidebarChannels.length > 0 && (
                  <>
                    <div className="sidebar-section-label">каналы</div>
                    {sidebarChannels.map((channel) => (
                      <button
                        className={`chat-list-item community-list-item ${activePage === 'community' && communityTarget.channelId === channel.id ? 'selected' : ''}`}
                        key={channel.id}
                        type="button"
                        onClick={() => openCommunity({ section: 'channels', channelId: channel.id })}
                      >
                        <span className="community-list-avatar channel">◈</span>
                        <span className="chat-list-text">
                          <strong>{channel.title}</strong>
                          <small>/{channel.slug} · {channel.joined ? 'подписан' : 'публичный'}</small>
                        </span>
                      </button>
                    ))}
                  </>
                )}

                {!loadingChats && !(chatFilter === 'all' ? (chats.length || sidebarGroups.length || sidebarChannels.length) : chatFilter === 'personal' ? chats.length : chatFilter === 'groups' ? sidebarGroups.length : sidebarChannels.length) && (
                  <div className="empty-list">
                    <div className="empty-icon">✳</div>
                    <strong>пока здесь тихо</strong>
                    <span>создай чат, группу или канал с помощью кнопки +</span>
                  </div>
                )}
                {loadingChats && !chats.length && !sidebarGroups.length && !sidebarChannels.length && (
                  <div className="empty-list">загружаем чаты...</div>
                )}
              </>
            )}
          </div>

          <div className="sidebar-account">
            <button
              type="button"
              className="sidebar-account-avatar"
              onClick={() => navigateFromQuickMenu('profile')}
              aria-label="открыть мой профиль"
              title="мой профиль"
            >
              <Avatar profile={myProfile} online={onlineUserIds.includes(session.user.id)} />
            </button>
            <div className="account-text">
              <strong>{displayName(myProfile)}</strong>
              <small>@{myProfile?.username ?? 'загрузка...'}</small>
            </div>
            <button
              className={`account-menu ${showQuickMenu ? 'active' : ''}`}
              type="button"
              onClick={() => setShowQuickMenu((value) => !value)}
              aria-label="открыть меню"
              aria-expanded={showQuickMenu}
            >
              ⋯
            </button>
            {showQuickMenu && (
              <div className="account-quick-menu" role="menu" aria-label="быстрое меню">
                <button type="button" role="menuitem" onClick={() => navigateFromQuickMenu('chats')}><span>▤</span>чаты</button>
                <button type="button" role="menuitem" onClick={() => navigateFromQuickMenu('search')}><span>⌕</span>поиск</button>
                <button type="button" role="menuitem" onClick={() => navigateFromQuickMenu('community')}><span>◈</span>группы и каналы</button>
                <button type="button" role="menuitem" onClick={() => navigateFromQuickMenu('settings')}><span>⚙</span>настройки</button>
                <div className="quick-menu-divider" />
                <button type="button" role="menuitem" className="quick-menu-logout" onClick={() => { setShowQuickMenu(false); void handleLogout(); }}><span>↪</span>выйти из аккаунта</button>
              </div>
            )}
          </div>
        </aside>

        <section className="main-panel">
          {activePage === 'community' ? (
            <RhythmCommunity
              userId={session.user.id}
              initialSection={communityTarget.section}
              initialGroupId={communityTarget.groupId ?? null}
              initialChannelId={communityTarget.channelId ?? null}
              onClose={() => {
                setActivePage('chats');
                setMobileChatOpen(false);
              }}
              onDataChanged={() => {
                void loadChats(session.user.id);
                void loadSidebarCommunities(session.user.id);
              }}
            />
          ) : activePage === 'profile' ? (
            <div className="profile-view readonly-profile-view">
              <div className="profile-card readonly-profile-card">
                <div className="avatar-editor-preview"><Avatar profile={myProfile} large online={onlineUserIds.includes(session.user.id)} /></div>
                <div className="profile-name">{displayName(myProfile)}</div>
                <div className="profile-username">@{myProfile?.username ?? 'загрузка...'}</div>
                <p className="readonly-profile-bio">{myProfile?.bio?.trim() || 'описание пока не добавлено'}</p>
                <div className="profile-stars-card">
                  <span className="profile-stars-icon">★</span>
                  <div><strong>{starBalance.toLocaleString('ru-RU')}</strong><small>звёзд Rhythm</small></div>
                  <button type="button" onClick={() => setActivePage('settings')}>настройки</button>
                </div>
                <section className="profile-gifts-section">
                  <div className="profile-gifts-heading-row">
                    <div className="settings-section-heading"><div><strong>мои подарки</strong><small>твоя коллекция полученных подарков</small></div><span className="settings-section-icon">✦</span></div>
                    <button
                      type="button"
                      className="profile-self-gift-button"
                      onClick={() => {
                        setGiftRecipientTarget({ id: session.user.id, username: myProfile?.username ?? 'ты', isSelf: true });
                        setGiftMessage('');
                        setGiftPickerOpen(true);
                        void loadGiftData();
                      }}
                    >
                      подарить себе
                    </button>
                  </div>
                  {receivedGifts.length ? (
                    <div className="profile-gifts-grid">
                      {receivedGifts.map((gift) => {
                        const upgradeCost = giftUpgradeCost(gift);
                        const canUpgrade = gift.is_nft && gift.upgradeable && gift.level < gift.max_level;
                        return (
                          <div className={`profile-gift-item rarity-${gift.rarity} ${gift.is_nft ? 'is-nft' : 'is-standard'}`} key={gift.gift_id}>
                            <button
                              type="button"
                              className="profile-gift-open"
                              onClick={() => setGiftMessagePreview({
                                content: `🎁 ${gift.is_nft ? 'NFT-' : ''}подарок: ${gift.gift_icon} ${gift.gift_name}${gift.is_nft && gift.serial_number ? ` · #${gift.serial_number}` : ''}${gift.is_limited ? ' · лимитированная серия' : ''}${gift.message ? `\n${gift.message}` : ''}`,
                                sender: `@${gift.sender_username}`,
                                createdAt: gift.created_at,
                                mine: false,
                              })}
                              aria-label={`посмотреть подарок ${gift.gift_name}`}
                            >
                              {gift.is_nft && <span className="profile-gift-nft-badge">NFT</span>}
                              <strong>{gift.gift_icon}</strong>
                              <span>{gift.gift_name}</span>
                              <small>от @{gift.sender_username}</small>
                              {gift.is_nft ? (
                                <small className="profile-gift-serial">экземпляр #{gift.serial_number ?? '—'} · уровень {gift.level}/{gift.max_level}</small>
                              ) : <small className="profile-gift-standard-label">обычный подарок</small>}
                              {gift.message && <small className="profile-gift-message">{gift.message}</small>}
                              <em>посмотреть</em>
                            </button>
                            {canUpgrade ? (
                              <button
                                type="button"
                                className="profile-gift-upgrade"
                                disabled={giftUpgradeBusyId === gift.gift_id || starBalance < upgradeCost}
                                onClick={() => void upgradeReceivedGift(gift)}
                              >
                                {giftUpgradeBusyId === gift.gift_id ? 'улучшаем…' : `улучшить · ★ ${upgradeCost.toLocaleString('ru-RU')}`}
                              </button>
                            ) : gift.is_nft ? <small className="profile-gift-maxed">{gift.level >= gift.max_level ? 'максимальный уровень' : 'коллекционный NFT'}</small> : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : <p className="settings-hint">подарков на данный момент нету.</p>}
                </section>
              </div>
            </div>
          ) : activePage === 'settings' ? (
            <div className="profile-view settings-page-view">
              <div className="profile-card">
                <div className="settings-page-heading"><span className="settings-page-kicker">RHYTHM</span><h1>настройки</h1><p>оформление, чаты, конфиденциальность и безопасность аккаунта</p><span className="settings-sync-state">{settingsBusy ? 'сохраняем изменения…' : 'настройки синхронизированы с аккаунтом'}</span></div>
                <div className="settings-quick-nav" aria-label="разделы настроек">
                  <button type="button" onClick={() => document.getElementById('settings-customization')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>◈ кастомизация</button>
                  <button type="button" onClick={() => document.getElementById('settings-new-year')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>❄ новый год</button>
                  <button type="button" onClick={() => document.getElementById('settings-chats')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>▤ настройки чатов</button>
                  <button type="button" onClick={() => document.getElementById('settings-privacy')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>◉ конфиденциальность</button>
                  <button type="button" onClick={() => document.getElementById('settings-notifications')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>♢ уведомления</button>
                  {['owner', 'admin', 'moderator'].includes(myRole) && <button type="button" onClick={() => document.getElementById('settings-admin')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>⌘ администрация</button>}
                </div>
                <div className="avatar-editor-preview">
                  {avatarPreview ? (
                    <img
                      src={avatarPreview}
                      alt="предпросмотр аватара"
                      style={{ transform: `scale(${avatarZoom})` }}
                    />
                  ) : (
                    <Avatar profile={myProfile} large online={onlineUserIds.includes(session.user.id)} />
                  )}
                </div>

                <div className="profile-name">{displayName(myProfile)}</div>
                <div className="profile-username">@{myProfile?.username ?? 'загрузка...'}</div>
                <div className="profile-email">{session.user.email}</div>

                <input
                  ref={avatarInputRef}
                  className="visually-hidden"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleAvatarSelect}
                />

                <div className="avatar-actions">
                  <button
                    className="save-profile-button"
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    disabled={profileBusy}
                  >
                    выбрать фотографию
                  </button>

                  {myProfile?.avatar_url && !avatarFile && (
                    <button
                      className="remove-avatar-button"
                      type="button"
                      onClick={() => void removeAvatar()}
                      disabled={profileBusy}
                    >
                      удалить аватар
                    </button>
                  )}
                </div>

                {avatarFile && (
                  <div className="avatar-crop-controls">
                    <label htmlFor="avatar-zoom">
                      масштаб изображения
                      <span>{avatarZoom.toFixed(1)}×</span>
                    </label>
                    <input
                      id="avatar-zoom"
                      type="range"
                      min="1"
                      max="2.5"
                      step="0.05"
                      value={avatarZoom}
                      onChange={(event) => setAvatarZoom(Number(event.target.value))}
                    />
                    <p>изображение будет обрезано до квадратного аватара</p>
                    <button
                      className="save-profile-button"
                      type="button"
                      onClick={() => void saveAvatar()}
                      disabled={profileBusy}
                    >
                      сохранить фотографию
                    </button>
                    <button
                      className="cancel-avatar-button"
                      type="button"
                      onClick={cancelAvatarSelection}
                      disabled={profileBusy}
                    >
                      отменить выбор
                    </button>
                  </div>
                )}

                <div className="profile-divider" />

                <div className="profile-editor">
                  <label>
                    <span className="settings-field-heading">username <button type="button" className="edit-pencil" aria-label="редактировать username" title="редактировать" onClick={() => document.getElementById('edit-username')?.focus()}>✎</button></span>
                    <div className="username-input">
                      <span>@</span>
                      <input
                        id="edit-username"
                        value={editUsername}
                        onChange={(event) => setEditUsername(event.target.value)}
                        maxLength={24}
                        minLength={3}
                        placeholder="your_username"
                        autoComplete="off"
                      />
                    </div>
                    <small>3–24 символа: латинские буквы, цифры и _</small>
                  </label>
                  <button
                    className="save-profile-button"
                    type="button"
                    onClick={() => void saveUsername()}
                    disabled={profileBusy || !myProfile}
                  >
                    сохранить username
                  </button>
                </div>

                <div className="profile-editor">
                  <label>
                    <span className="settings-field-heading">display name <button type="button" className="edit-pencil" aria-label="редактировать display name" title="редактировать" onClick={() => document.getElementById('edit-display-name')?.focus()}>✎</button></span>
                    <input
                      id="edit-display-name"
                      value={editDisplayName}
                      onChange={(event) => setEditDisplayName(event.target.value)}
                      maxLength={50}
                      placeholder="твоё имя"
                    />
                    <small>это имя будут видеть другие пользователи</small>
                  </label>
                  <button
                    className="save-profile-button"
                    type="button"
                    onClick={() => void saveDisplayName()}
                    disabled={profileBusy || !myProfile}
                  >
                    сохранить display name
                  </button>
                </div>

                <div className="profile-editor">
                  <label>
                    <span className="settings-field-heading">описание профиля <button type="button" className="edit-pencil" aria-label="редактировать описание профиля" title="редактировать" onClick={() => document.getElementById('edit-bio')?.focus()}>✎</button></span>
                    <textarea
                      id="edit-bio"
                      className="bio-input"
                      value={editBio}
                      onChange={(event) => setEditBio(event.target.value)}
                      maxLength={160}
                      rows={3}
                      placeholder="расскажи немного о себе..."
                    />
                    <small>{editBio.length}/160 символов</small>
                  </label>
                  <button
                    className="save-profile-button"
                    type="button"
                    onClick={() => void saveBio()}
                    disabled={profileBusy || !myProfile}
                  >
                    сохранить bio
                  </button>
                </div>

                <div className="profile-divider" />
                <section id="settings-customization" className="settings-section">
                  <div className="settings-section-heading">
                    <div><strong>кастомизация</strong><small>оформление rhythm</small></div>
                    <span className="settings-section-icon">◈</span>
                  </div>
                  <div className="appearance-picker-block">
                    <div className="appearance-picker-heading">
                      <strong>тема приложения</strong>
                      <small>выбери основу оформления</small>
                    </div>
                    <div className="theme-choice-grid" role="group" aria-label="тема приложения">
                      {THEME_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          className={`theme-choice ${userSettings.theme === option.value ? 'selected' : ''}`}
                          aria-pressed={userSettings.theme === option.value}
                          onClick={() => void saveUserSetting('theme', option.value)}
                        >
                          <span className={`theme-choice-preview theme-choice-preview-${option.value}`}>
                            <span className="theme-preview-rail" />
                            <span className="theme-preview-panel"><i /><i /><b /></span>
                          </span>
                          <span className="theme-choice-copy"><strong>{option.label}</strong><small>{option.note}</small></span>
                          <span className="theme-choice-check" aria-hidden="true">{userSettings.theme === option.value ? '✓' : ''}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="appearance-picker-block">
                    <div className="appearance-picker-heading">
                      <strong>акцентный цвет</strong>
                      <small>окрашивает фон, панели, навигацию и элементы управления</small>
                    </div>
                    <div className="accent-choice-grid" role="group" aria-label="акцентный цвет">
                      {ACCENT_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          className={`accent-choice ${userSettings.accent_color === option.value ? 'selected' : ''}`}
                          style={{ '--accent-choice-color': option.color } as CSSProperties}
                          aria-label={`акцентный цвет: ${option.label}`}
                          aria-pressed={userSettings.accent_color === option.value}
                          onClick={() => void saveUserSetting('accent_color', option.value)}
                        >
                          <span className="accent-choice-dot" />
                          <span>{option.label}</span>
                          <span className="accent-choice-check" aria-hidden="true">{userSettings.accent_color === option.value ? '✓' : ''}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="appearance-live-preview">
                    <div className="appearance-live-preview-heading"><span>предпросмотр</span><small>{THEME_OPTIONS.find((option) => option.value === userSettings.theme)?.label} · {ACCENT_OPTIONS.find((option) => option.value === userSettings.accent_color)?.label}</small></div>
                    <div className="appearance-live-preview-row">
                      <span className="appearance-live-avatar">r.</span>
                      <span className="appearance-live-message"><strong>rhythm</strong><small>фон интерфейса адаптируется к выбранному цвету</small></span>
                      <span className="appearance-live-pill">акцент</span>
                    </div>
                  </div>
                </section>

                <section id="settings-new-year" className="settings-section winter-settings-section">
                  <div className="settings-section-heading">
                    <div><strong>новогоднее оформление</strong><small>снег, сугробы и праздничная гирлянда</small></div>
                    <span className="settings-section-icon">❄</span>
                  </div>
                  <div className="winter-settings-preview" aria-hidden="true">
                    <span className="winter-preview-snow winter-preview-snow-one">✦</span>
                    <span className="winter-preview-snow winter-preview-snow-two">❄</span>
                    <svg className="winter-preview-tree" viewBox="0 0 72 94">
                      <path d="M36 5 21 28h8L15 47h13L10 68h52L44 47h13L43 28h8L36 5Z" fill="#237e5b"/>
                      <path d="M36 5 21 28h8L15 47h13L10 68h52L44 47h13L43 28h8L36 5Z" fill="none" stroke="#70c89b" strokeWidth="1.5"/>
                      <path d="M32 68h8v15h-8z" fill="#8e5b3d"/>
                      <path d="M24 34c8 5 13 5 23 1M19 52c10 5 23 6 34 1" fill="none" stroke="#f2d38b" strokeWidth="2.4" strokeLinecap="round"/>
                      <circle cx="29" cy="35" r="2.6" fill="#ff6c75"/><circle cx="43" cy="38" r="2.6" fill="#75baff"/>
                      <circle cx="22" cy="52" r="2.6" fill="#ffd166"/><circle cx="49" cy="54" r="2.6" fill="#d89aff"/>
                      <path d="m36 0 2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7L36 0Z" fill="#ffd166"/>
                    </svg>
                    <span className="winter-preview-copy"><strong>зимняя атмосфера</strong><small>{userSettings.new_year_effects_enabled ? 'снег уже идёт в rhythm' : 'праздничные эффекты выключены'}</small></span>
                  </div>
                  <label className="settings-toggle">
                    <span><strong>включить новогодние эффекты</strong><small>анимированный снег, снежные края, ёлка и мерцающие огни</small></span>
                    <input type="checkbox" checked={userSettings.new_year_effects_enabled} onChange={(event) => void saveUserSetting('new_year_effects_enabled', event.target.checked)} />
                  </label>
                  <div className="settings-hint">настройка сохраняется в аккаунте и применяется на всех устройствах. выключи её здесь, чтобы полностью убрать праздничное оформление.</div>
                </section>

                <section id="settings-chats" className="settings-section">
                  <div className="settings-section-heading">
                    <div><strong>настройки чатов</strong><small>текст и форма сообщений</small></div>
                    <span className="settings-section-icon">▤</span>
                  </div>
                  <label className="settings-range">
                    <span>размер текста <b>{userSettings.message_font_size}px</b></span>
                    <input type="range" min="11" max="20" step="1" value={userSettings.message_font_size} onChange={(event) => void saveUserSetting('message_font_size', Number(event.target.value))} />
                  </label>
                  <label className="settings-range">
                    <span>скругление сообщений <b>{userSettings.message_radius}px</b></span>
                    <input type="range" min="6" max="30" step="1" value={userSettings.message_radius} onChange={(event) => void saveUserSetting('message_radius', Number(event.target.value))} />
                  </label>
                  <div className="settings-message-preview" style={{ fontSize: `${userSettings.message_font_size}px`, borderRadius: `${userSettings.message_radius}px` }}>так будут выглядеть сообщения</div>
                </section>

                <section id="settings-privacy" className="settings-section">
                  <div className="settings-section-heading">
                    <div><strong>конфиденциальность</strong><small>контроль видимости аккаунта</small></div>
                    <span className="settings-section-icon">◉</span>
                  </div>
                  <label className="settings-toggle">
                    <span><strong>показывать статус «в сети»</strong><small>если выключено, другие не увидят твой онлайн</small></span>
                    <input type="checkbox" checked={userSettings.show_online_status} onChange={(event) => void saveUserSetting('show_online_status', event.target.checked)} />
                  </label>
                  <div className={`cloud-password-card ${cloudPasswordEnabled ? 'is-enabled' : 'is-disabled'}`}>
                    <div className="cloud-password-heading">
                      <div className="cloud-password-title-wrap">
                        <span className="cloud-password-icon" aria-hidden="true">⌑</span>
                        <span><strong>облачный пароль</strong><small>необязательная защита входа на новых устройствах</small></span>
                      </div>
                      <span className={`cloud-password-state ${cloudPasswordEnabled ? 'on' : ''}`}>
                        {cloudPasswordStatusLoading ? 'проверяем' : !cloudPasswordStatusLoaded ? 'не проверен' : cloudPasswordEnabled ? 'включён' : 'выключен'}
                      </span>
                    </div>
                    <p className="cloud-password-description">
                      {cloudPasswordEnabled
                        ? 'защита активна. новое устройство сначала подтверждает почту, затем вводит облачный пароль.'
                        : 'по умолчанию выключен. задай отдельный пароль, только если хочешь дополнительную защиту.'}
                    </p>
                    <div className="cloud-password-flow" aria-label="порядок входа на новом устройстве">
                      <span className="cloud-flow-step"><b>1</b> код на почту</span>
                      <i aria-hidden="true">→</i>
                      <span className={`cloud-flow-step ${cloudPasswordEnabled ? 'active' : 'optional'}`}><b>2</b> облачный пароль</span>
                    </div>
                    {cloudPasswordStatusMessage && <div className="cloud-password-status-message">{cloudPasswordStatusMessage}</div>}
                    {!deviceIsTrusted && (
                      <div className="cloud-password-trust-note">включить, изменить или отключить облачный пароль можно только с доверенного устройства. это устройство пока не доверенное.</div>
                    )}
                    {cloudPasswordEnabled && (
                      <label className="settings-control cloud-password-field">
                        <span>текущий облачный пароль</span>
                        <input type="password" value={cloudPasswordCurrent} onChange={(event) => setCloudPasswordCurrent(event.target.value)} autoComplete="current-password" placeholder="для смены или отключения" maxLength={128} />
                      </label>
                    )}
                    <label className="settings-control cloud-password-field">
                      <span>{cloudPasswordEnabled ? 'новый облачный пароль' : 'создать облачный пароль'}</span>
                      <input type="password" value={cloudPassword} onChange={(event) => setCloudPassword(event.target.value)} autoComplete="new-password" minLength={8} maxLength={128} placeholder="не менее 8 символов" />
                    </label>
                    <label className="settings-control cloud-password-field">
                      <span>повторить облачный пароль</span>
                      <input type="password" value={cloudPasswordConfirm} onChange={(event) => setCloudPasswordConfirm(event.target.value)} autoComplete="new-password" minLength={8} maxLength={128} placeholder="повтори пароль" />
                    </label>
                    <div className="cloud-password-actions">
                      <button type="button" className="save-profile-button" disabled={!deviceIsTrusted || !cloudPasswordStatusLoaded || cloudPasswordBusy || cloudPasswordStatusLoading || !cloudPassword} onClick={() => void saveCloudPassword()}>
                        {cloudPasswordBusy ? 'сохраняем...' : cloudPasswordEnabled ? 'изменить облачный пароль' : 'включить облачный пароль'}
                      </button>
                      {cloudPasswordEnabled && <button type="button" className="chat-action-button delete" disabled={!deviceIsTrusted || !cloudPasswordStatusLoaded || cloudPasswordBusy || cloudPasswordStatusLoading || !cloudPasswordCurrent} onClick={() => void disableCloudPassword()}>отключить</button>}
                      <button type="button" className="cloud-password-refresh" disabled={cloudPasswordStatusLoading || cloudPasswordBusy} onClick={() => void loadCloudPasswordStatus()}>{cloudPasswordStatusLoading ? 'проверяем...' : 'обновить статус'}</button>
                    </div>
                    <div className="settings-hint">если пароль не задан, новые устройства входят только по коду из почты. облачный пароль не требуется при регистрации и не влияет на друзей, которые его не включали.</div>
                  </div>
                  <div className="settings-hint">заблокированные пользователи управляются отдельно в разделе «личная блокировка» ниже.</div>
                </section>

                <section id="settings-notifications" className="settings-section">
                  <div className="settings-section-heading">
                    <div><strong>уведомления</strong><small>сообщения и звуковые сигналы</small></div>
                    <span className="settings-section-icon">♢</span>
                  </div>
                  <label className="settings-toggle">
                    <span><strong>уведомления</strong><small>показывать уведомления о новых сообщениях</small></span>
                    <input type="checkbox" checked={userSettings.notifications_enabled} onChange={(event) => void saveUserSetting('notifications_enabled', event.target.checked)} />
                  </label>
                  <label className="settings-toggle">
                    <span><strong>звук уведомлений</strong><small>проигрывать звук при новом сообщении</small></span>
                    <input type="checkbox" checked={userSettings.notification_sound_enabled} disabled={!userSettings.notifications_enabled} onChange={(event) => void saveUserSetting('notification_sound_enabled', event.target.checked)} />
                  </label>
                  <button className="save-profile-button" type="button" onClick={() => void enableNotifications()} disabled={!userSettings.notifications_enabled}>разрешить системные уведомления браузера</button>
                  <div className="settings-hint">системные уведомления приходят, пока сайт открыт и браузер разрешает уведомления. для push при закрытом браузере потребуется отдельная настройка.</div>
                </section>

                <section id="settings-devices" className="settings-section">
                  <div className="settings-section-heading">
                    <div><strong>авторизованные устройства</strong><small>управление сессиями аккаунта</small></div>
                    <span className="settings-section-icon">▣</span>
                  </div>
                  <div className={`device-trust-status ${deviceIsTrusted ? 'trusted' : 'untrusted'}`}>
                    {deviceIsTrusted
                      ? 'это устройство доверенное. управление другими сессиями доступно.'
                      : `это устройство пока недоверенное. управление станет доступно ${deviceTrustedAt ? `после ${new Date(deviceTrustedAt).toLocaleString('ru-RU')}` : 'через 48 часов после подтверждения'}.`}
                  </div>
                  <button type="button" className="save-profile-button" disabled={deviceListBusy} onClick={() => void refreshDeviceList()}>
                    {deviceListBusy ? 'обновляем...' : 'обновить список устройств'}
                  </button>
                  <button type="button" className="chat-action-button delete" disabled={!deviceIsTrusted || deviceListBusy || deviceList.every((device) => device.is_current)} onClick={() => void revokeAllOtherDevices()}>
                    отключить все остальные устройства
                  </button>
                  <div className="device-list">
                    {deviceList.map((device) => (
                      <div className="device-row" key={device.device_id}>
                        <div className="device-row-icon">{device.platform.toLowerCase().includes('android') || device.platform.toLowerCase().includes('ios') ? '▯' : '▣'}</div>
                        <div className="device-row-info">
                          <strong>{device.device_name}{device.is_current ? ' · это устройство' : ''}</strong>
                          <small>{device.platform}</small>
                          <small>добавлено: {new Date(device.first_seen_at).toLocaleString('ru-RU')}</small>
                          <small>последняя активность: {new Date(device.last_seen_at).toLocaleString('ru-RU')}</small>
                        </div>
                        <div className="device-row-side">
                          <span className={device.is_trusted ? 'device-state trusted' : 'device-state untrusted'}>{device.is_trusted ? 'доверенное' : 'недоверенное'}</span>
                          <button type="button" className="chat-action-button delete" disabled={!deviceIsTrusted || device.is_current || deviceListBusy} onClick={() => void revokeDevice(device.device_id)}>
                            завершить
                          </button>
                        </div>
                      </div>
                    ))}
                    {!deviceList.length && <div className="settings-hint">список пока пуст или ещё не обновлён.</div>}
                  </div>
                  <div className="settings-hint">новое устройство подтверждается кодом из почты и, если включён, облачным паролем. обычные устройства получают доверие через 48 часов; владелец и администратор после проверки почты получают доверие сразу.</div>
                </section>

                {['owner', 'admin', 'moderator'].includes(myRole) && (
                  <section id="settings-admin" className="settings-section admin-settings-section">
                    <div className="settings-section-heading">
                      <div><strong>администрирование rhythm</strong><small>твоя роль: {myRole}</small></div>
                      <span className="settings-section-icon">⌘</span>
                    </div>
                    <div className="admin-user-search">
                      <input
                        value={adminLookupInput}
                        onChange={(event) => setAdminLookupInput(event.target.value)}
                        onKeyDown={(event) => { if (event.key === 'Enter') void findAdminTarget(); }}
                        placeholder="найти по username"
                        maxLength={25}
                      />
                      <button type="button" className="save-profile-button" disabled={adminBusy} onClick={() => void findAdminTarget()}>
                        {adminBusy ? '...' : 'найти'}
                      </button>
                    </div>
                    {adminTarget && (
                      <div className="admin-target-card">
                        <div className="admin-target-person">
                          <Avatar profile={adminTarget} online={onlineUserIds.includes(adminTarget.id)} />
                          <div className="account-text">
                            <strong>{displayName(adminTarget)}</strong>
                            <small>@{adminTarget.username} · {adminTarget.role}</small>
                          </div>
                        </div>
                        <div className="admin-target-status">
                          {adminTarget.is_banned ? `глобальный бан: ${adminTarget.ban_reason || 'причина не указана'}` : 'аккаунт не заблокирован'}
                        </div>
                        <button
                          type="button"
                          className="chat-action-button delete"
                          disabled={adminBusy || !deviceIsTrusted || adminTarget.id === session.user.id || (myRole === 'moderator' && adminTarget.role !== 'user') || (myRole === 'admin' && !['user', 'moderator'].includes(adminTarget.role))}
                          onClick={() => void toggleAdminBan()}
                        >
                          {adminTarget.is_banned ? 'снять глобальный бан' : 'глобально заблокировать'}
                        </button>
                        {myRole === 'owner' && adminTarget.id !== session.user.id && (
                          <>
                            <label className="settings-control">
                              <span>роль пользователя</span>
                              <select value={adminTargetRole} disabled={!deviceIsTrusted} onChange={(event) => setAdminTargetRole(event.target.value)}>
                                <option value="user">пользователь</option>
                                <option value="moderator">модератор</option>
                                <option value="admin">администратор</option>
                              </select>
                            </label>
                            <button type="button" className="save-profile-button" disabled={adminBusy || !deviceIsTrusted || adminTargetRole === adminTarget.role} onClick={() => void setAdminTargetRoleAction()}>
                              сохранить роль
                            </button>
                            <div className="admin-stars-grant">
                              <label className="settings-control"><span>начислить звёзды</span><input type="number" min="1" max="1000000" value={adminStarGrant} onChange={(event) => setAdminStarGrant(event.target.value)} /></label>
                              <button type="button" className="save-profile-button" disabled={adminBusy || !deviceIsTrusted} onClick={() => void grantStarsToTarget()}>начислить</button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                    <div className="settings-hint">назначать администраторов может только владелец. бан, смена ролей и управление устройствами доступны только с доверенного устройства после 48 часов. важные действия проверяются на сервере и записываются в журнал.</div>
                  </section>
                )}

                {settingsBusy && <div className="profile-loading">сохраняем настройки...</div>}

                {profileBusy && (
                  <div className="profile-loading">сохраняем изменения...</div>
                )}
                {profileMessage && (
                  <div className="profile-message">{profileMessage}</div>
                )}

                <div className="profile-divider" />
                <section className="blocked-users-section">
                  <div className="blocked-users-heading">
                    <strong>личная блокировка</strong>
                    <small>список виден только тебе. это не глобальный бан.</small>
                  </div>
                  {blockedProfiles.length ? (
                    <div className="blocked-users-list">
                      {blockedProfiles.map((blocked) => (
                        <div className="blocked-user-row" key={blocked.id}>
                          <Avatar profile={blocked} />
                          <div className="account-text">
                            <strong>{displayName(blocked)}</strong>
                            <small>@{blocked.username}</small>
                          </div>
                          <button
                            type="button"
                            className="unblock-user-button"
                            disabled={privacyBusy}
                            onClick={() => void unblockUser(blocked.id)}
                          >
                            разблокировать
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="blocked-users-empty">ты никого не заблокировал</p>
                  )}
                </section>
                <div className="profile-divider" />
                <div className="profile-note">твой аккаунт rhythm beta</div>
                <button
                  className="logout-button"
                  type="button"
                  onClick={() => void handleLogout()}
                >
                  выйти из аккаунта
                </button>
              </div>
            </div>
          ) : activePage === 'search' ? (
            <div className="welcome-view">
              <div className="welcome-orb">⌕</div>
              <h1>найди своих людей</h1>
              <p>
                начни вводить username в строку поиска.
                <br />
                открой профиль пользователя или сразу начни переписку.
              </p>
            </div>
          ) : selectedChat ? (
            <>
              <header className="chat-header">
                <button
                  className="mobile-back"
                  type="button"
                  onClick={() => { setShowChatActionsMenu(false); setShowPinnedMessagesInMenu(false); setMobileChatOpen(false); }}
                  aria-label="назад к чатам"
                >
                  ←
                </button>
                <div className="chat-header-identity">
                  <button
                    className="chat-avatar-trigger"
                    type="button"
                    onClick={() => openPublicProfile(selectedChat.partner)}
                    aria-label={`открыть профиль ${displayName(selectedChat.partner)}`}
                    title={`профиль ${displayName(selectedChat.partner)}`}
                  >
                    <Avatar profile={selectedChat.partner} online={onlineUserIds.includes(selectedChat.partner.id)} />
                  </button>
                  <div className="chat-header-info">
                    <strong>{displayName(selectedChat.partner)}</strong>
                    <span className={`chat-presence-line ${typingConversations[selectedChat.id] ? 'typing' : onlineUserIds.includes(selectedChat.partner.id) ? 'online' : 'offline'}`}>
                      {typingConversations[selectedChat.id]
                        ? 'печатает...'
                        : onlineUserIds.includes(selectedChat.partner.id)
                          ? 'в сети'
                          : formatLastSeen(lastSeenByUser[selectedChat.partner.id])}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className={`chat-actions-trigger ${showChatActionsMenu ? 'active' : ''}`}
                  onClick={() => {
                    setShowChatActionsMenu((value) => !value);
                    setShowPinnedMessagesInMenu(false);
                  }}
                  aria-label={showChatActionsMenu ? 'закрыть действия чата' : 'действия чата'}
                  aria-expanded={showChatActionsMenu}
                  aria-haspopup="menu"
                  title="действия чата"
                >
                  ⋯
                </button>
                <button
                  type="button"
                  className="chat-actions-scrim"
                  hidden={!showChatActionsMenu}
                  aria-label="закрыть меню действий чата"
                  onClick={() => { setShowChatActionsMenu(false); setShowPinnedMessagesInMenu(false); }}
                />
                <div className="chat-actions-menu" role="menu" aria-label="действия чата" hidden={!showChatActionsMenu}>
                  <div id="rhythm-call-actions" className="chat-call-actions" aria-label="звонки" />
                  <div className="chat-actions-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className={`chat-menu-item ${showPinnedMessagesInMenu ? 'expanded' : ''}`}
                    aria-expanded={showPinnedMessagesInMenu}
                    onClick={() => setShowPinnedMessagesInMenu((value) => !value)}
                  >
                    <span>⌖</span>
                    <strong>закреплённые сообщения</strong>
                    <small className="chat-menu-count">{pinnedMessages.length}</small>
                    <span className="chat-menu-chevron">{showPinnedMessagesInMenu ? '⌃' : '⌄'}</span>
                  </button>
                  {showPinnedMessagesInMenu && (
                    <div className="chat-pinned-menu-list" role="group" aria-label="список закреплённых сообщений">
                      {pinnedMessages.length > 0 ? pinnedMessages.map((pinned) => {
                        const pinnedLabel = pinned.message_type === 'text'
                          ? pinned.content.trim().slice(0, 72) || 'пустое сообщение'
                          : pinned.mime_type === 'image/gif'
                            ? 'GIF'
                            : pinned.message_type === 'voice'
                              ? 'голосовое сообщение'
                              : pinned.message_type === 'video_note'
                                ? 'видеокружок'
                                : pinned.message_type === 'image'
                                  ? 'фотография'
                                  : 'вложение';
                        return (
                          <button
                            key={pinned.id}
                            type="button"
                            className="chat-pinned-menu-item"
                            title="перейти к закреплённому сообщению"
                            onClick={() => {
                              setShowChatActionsMenu(false);
                              setShowPinnedMessagesInMenu(false);
                              window.setTimeout(() => {
                                document.getElementById(`rhythm-message-${pinned.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              }, 40);
                            }}
                          >
                            <span className="chat-pinned-menu-icon">⌖</span>
                            <span className="chat-pinned-menu-text">{pinnedLabel}</span>
                            <span className="chat-pinned-menu-date">{new Date(pinned.pinned_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</span>
                          </button>
                        );
                      }) : (
                        <p className="chat-pinned-menu-empty">пока нет закреплённых сообщений</p>
                      )}
                    </div>
                  )}
                  <div className="chat-actions-divider" />
                  <input
                    ref={wallpaperInputRef}
                    className="visually-hidden"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/avif"
                    onChange={(event) => void uploadChatWallpaper(event.target.files?.[0])}
                  />
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-menu-item"
                    disabled={wallpaperBusy}
                    onClick={() => {
                      setShowChatActionsMenu(false);
                      wallpaperInputRef.current?.click();
                    }}
                  >
                    <span>▧</span><strong>{wallpaperBusy ? 'сохраняем обои...' : 'сменить обои'}</strong>
                  </button>
                  {chatWallpaper?.wallpaper_path && (
                    <button
                      type="button"
                      role="menuitem"
                      className="chat-menu-item"
                      disabled={wallpaperBusy}
                      onClick={() => { setShowChatActionsMenu(false); void resetChatWallpaper(); }}
                    >
                      <span>↺</span><strong>сбросить обои</strong>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-menu-item"
                    onClick={() => void toggleChatNotifications()}
                  >
                    <span>{userSettings.notifications_enabled ? '◉' : '○'}</span>
                    <strong>{userSettings.notifications_enabled ? 'выключить уведомления' : 'включить уведомления'}</strong>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={`chat-menu-item ${selectedChatBlocked ? 'unblock' : 'block'}`}
                    disabled={privacyBusy}
                    onClick={() => { setShowChatActionsMenu(false); void toggleSelectedUserBlock(); }}
                  >
                    <span>{selectedChatBlocked ? '♧' : '⊘'}</span>
                    <strong>{privacyBusy ? '...' : selectedChatBlocked ? 'разблокировать пользователя' : 'заблокировать пользователя'}</strong>
                  </button>
                  <div className="chat-actions-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-menu-item danger"
                    disabled={chatActionBusy}
                    onClick={() => { setShowChatActionsMenu(false); void deleteSelectedChat(); }}
                  >
                    <span>⌫</span><strong>{chatActionBusy ? 'удаляем...' : 'удалить чат'}</strong>
                  </button>
                </div>
              </header>

              <div
                className={`messages-area ${chatWallpaper?.imageUrl ? 'has-chat-wallpaper' : ''}`}
                style={chatWallpaper?.imageUrl ? ({
                  '--chat-wallpaper-image': `url("${chatWallpaper.imageUrl}")`,
                  '--chat-wallpaper-dim': `${chatWallpaper.wallpaper_dim ?? 25}%`,
                  '--chat-wallpaper-blur': `${chatWallpaper.wallpaper_blur ?? 0}px`,
                } as CSSProperties) : undefined}
              >
                {loadingMessages && messages.length === 0 ? (
                  <div className="message-placeholder">загружаем сообщения...</div>
                ) : messages.length === 0 ? (
                  <div className="first-message">
                    <Avatar profile={selectedChat.partner} large online={onlineUserIds.includes(selectedChat.partner.id)} />
                    <h2>{displayName(selectedChat.partner)}</h2>
                    <p>
                      это начало вашей переписки.
                      <br />
                      отправь первое сообщение.
                    </p>
                  </div>
                ) : (
                  <div className="message-list">
                    {messages.map((message) => {
                      const mine = message.sender_id === session.user.id;
                      const isGiftMessage = message.message_type === 'text' && message.content.startsWith('🎁 ');
                      return (
                        <div
                          className={`message-row ${mine ? 'mine' : 'theirs'}${isGiftMessage ? ' gift-message-row' : ''}`}
                          key={message.id}
                          id={`rhythm-message-${message.id}`}
                        >
                          <MessageActionSurface
                            className={isGiftMessage ? 'centered' : mine ? 'mine' : 'theirs'}
                            isPinned={pinnedMessages.some((item) => item.id === message.id)}
                            busy={pinBusyId === message.id || messageDeleteBusyId === message.id}
                            canDelete={mine}
                            onTogglePin={() => { if (pinBusyId !== message.id) void toggleMessagePin(message); }}
                            onDelete={() => void deleteDirectMessage(message)}
                          >
                            <div className={`message-bubble ${pinnedMessages.some((item) => item.id === message.id) ? 'message-is-pinned' : ''}`}>
                              {message.message_type === 'text' ? (
                                message.content.startsWith('🎁 ')
                                  ? <GiftMessageCard
                                      content={message.content}
                                      mine={mine}
                                      onOpen={() => setGiftMessagePreview({
                                        content: message.content,
                                        sender: mine ? 'ты' : `@${selectedChat.partner.username}`,
                                        createdAt: message.created_at,
                                        mine,
                                      })}
                                    />
                                  : <p>{message.content}</p>
                              ) : (
                                <MessageAttachment message={message} />
                              )}
                              <div className="message-bubble-meta">
                                <span className="message-time">{formatTime(message.created_at)}</span>
                                {mine && <MessageReceipt summary={messageReceiptStatuses[message.id]} />}
                              </div>
                            </div>
                          </MessageActionSurface>
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              {selectedChatBlocked ? (
                <div className="blocked-chat-notice">
                  <strong>пользователь заблокирован тобой</strong>
                  <span>блокировка действует только в твоём аккаунте и не является глобальным баном</span>
                  <button type="button" onClick={() => void toggleSelectedUserBlock()} disabled={privacyBusy}>
                    разблокировать пользователя
                  </button>
                </div>
              ) : (
                <>
                  <form
                    className="composer"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void sendMessage();
                    }}
                  >
                    <AttachmentUploadButton
                      conversationId={selectedChat.id}
                      userId={session.user.id}
                      disabled={sendBusy}
                      onSent={() => {
                        void loadMessages(selectedChat.id);
                        void loadChats(session.user.id);
                      }}
                    />
                    <textarea
                      value={draft}
                      onChange={(event) => updateDirectDraft(event.target.value)}
                      onBlur={() => {
                        if (!selectedChatId) return;
                        broadcastDirectTyping(selectedChatId, false);
                        const typingTimer = typingTimersRef.current.get(selectedChatId);
                        if (typingTimer) clearTimeout(typingTimer);
                        typingTimersRef.current.delete(selectedChatId);
                        typingLastSentRef.current.delete(selectedChatId);
                      }}
                      onKeyDown={handleComposerKeyDown}
                      placeholder="сообщение..."
                      rows={1}
                    />
                    <button type="button" className="composer-tool-button gift-trigger" onClick={() => {
                      const nextOpen = !giftPickerOpen;
                      setGiftRecipientTarget(nextOpen && selectedChat?.partner
                        ? { id: selectedChat.partner.id, username: selectedChat.partner.username, isSelf: false }
                        : null);
                      setGiftPickerOpen(nextOpen);
                      setEmojiPickerOpen(false);
                      if (nextOpen) void loadGiftData();
                    }} aria-label="отправить подарок">♔</button>
                    <button type="button" className="composer-tool-button emoji-trigger" onClick={() => { setEmojiPickerOpen((value) => !value); setGiftPickerOpen(false); }} aria-label="эмодзи">☺</button>
                    <RecorderControls
                      conversationId={selectedChat.id}
                      userId={session.user.id}
                      disabled={sendBusy}
                      onSent={() => {
                        void loadMessages(selectedChat.id);
                        void loadChats(session.user.id);
                      }}
                    />
                    <button
                      className="send-button"
                      type="submit"
                      disabled={!draft.trim() || sendBusy}
                      aria-label="отправить сообщение"
                    >
                      {sendBusy ? '…' : '↑'}
                    </button>
                  </form>
                  {emojiPickerOpen && (
                    <div className="composer-popover emoji-popover">
                      {['🙂', '😂', '❤️', '👍', '🔥', '✨', '🥳', '😎', '👀', '🙏', '🎉', '💜'].map((emoji) => (
                        <button type="button" key={emoji} onClick={() => { setDraft((current) => `${current}${emoji}`); setEmojiPickerOpen(false); }}>{emoji}</button>
                      ))}
                    </div>
                  )}
                  <div className="composer-hint">
                    enter — отправить · shift + enter — новая строка
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="welcome-view">
              <div className="welcome-orb">r.</div>
              <h1>твоё пространство общения</h1>
              <p>
                выбери диалог слева или найди пользователя,
                <br />
                чтобы начать новую переписку.
              </p>
              <button
                className="primary-button welcome-button"
                type="button"
                onClick={() => {
                  setActivePage('search');
                  setMobileChatOpen(false);
                }}
              >
                найти собеседника
              </button>
            </div>
          )}

          {notice && (
            <div className="floating-notice">
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice('')}
                aria-label="закрыть уведомление"
              >
                ×
              </button>
            </div>
          )}
        </section>
      </div>

      {userSettings.new_year_effects_enabled && (
        <div className="winter-effects" aria-hidden="true">
          <div className="winter-top-snow" />
          <div className="winter-garland">
            <svg className="winter-garland-wire" viewBox="0 0 1440 22" preserveAspectRatio="none">
              <path d="M0 5 C120 5 180 17 360 17 C540 17 600 5 720 5 C840 5 900 17 1080 17 C1260 17 1320 5 1440 5" />
            </svg>
            <div className="winter-garland-lights">
              {WINTER_GARLAND_BULBS.map((color, index) => {
                const progress = index / (WINTER_GARLAND_BULBS.length - 1);
                const wireY = 5 + 12 * (1 - Math.cos(progress * Math.PI * 4)) / 2;
                return (
                  <span
                    key={index}
                    className="winter-garland-bulb"
                    style={{
                      left: `${3 + index * 6.7}%`,
                      top: `${wireY - 4.5}px`,
                      '--winter-bulb-color': color,
                      animationDelay: `${index * -0.31}s`,
                    } as CSSProperties}
                  />
                );
              })}
            </div>
          </div>
          {WINTER_SNOWFLAKES.map((flake) => (
            <span
              key={flake.id}
              className={`winter-flake ${flake.id % 4 === 0 ? 'winter-flake-large' : ''}`}
              style={{ left: `${flake.left}%`, fontSize: `${flake.size}px`, animationDuration: `${flake.duration}s`, animationDelay: `${flake.delay}s`, '--winter-flake-drift': `${flake.drift}px` } as CSSProperties}
            >❄</span>
          ))}
          <div className="winter-snowbank winter-snowbank-back" />
          <div className="winter-snowbank winter-snowbank-front" />
          <div className="winter-tree">
            <svg viewBox="0 0 88 124">
              <path d="M44 5 26 31h9L18 53h13L11 78h66L57 53h13L53 31h9L44 5Z" fill="#176847" stroke="#69bd90" strokeWidth="1.6" strokeLinejoin="round"/>
              <path d="M44 5 26 31h9L18 53h13L11 78h66L57 53h13L53 31h9L44 5Z" fill="url(#winter-tree-shade)" opacity=".55"/>
              <path d="M38 78h12v21H38z" fill="#8d593b"/>
              <path d="M29 37c9 6 20 7 31 2M22 59c13 7 29 7 44 1" fill="none" stroke="#e6c77e" strokeWidth="2.6" strokeLinecap="round"/>
              <circle className="winter-tree-bulb bulb-red" cx="34" cy="38" r="3.1"/><circle className="winter-tree-bulb bulb-blue" cx="53" cy="43" r="3.1"/>
              <circle className="winter-tree-bulb bulb-gold" cx="24" cy="59" r="3.1"/><circle className="winter-tree-bulb bulb-pink" cx="61" cy="60" r="3.1"/>
              <circle className="winter-tree-bulb bulb-blue" cx="43" cy="71" r="3.1"/>
              <path d="m44 0 2.7 5.4 6 .9-4.4 4.3 1 6.1-5.3-2.9-5.3 2.9 1-6.1-4.4-4.3 6-.9L44 0Z" fill="#ffd46e" stroke="#fff0b8" strokeWidth=".8"/>
              <defs><linearGradient id="winter-tree-shade" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#6be0a7" stopOpacity=".4"/><stop offset="1" stopColor="#061d16" stopOpacity=".3"/></linearGradient></defs>
            </svg>
          </div>
        </div>
      )}

      <CallCenter
        userId={session.user.id}
        conversationId={selectedChat?.id ?? null}
        peerId={selectedChat?.partner?.id ?? null}
        peerName={selectedChat ? displayName(selectedChat.partner) : 'собеседник'}
        canCall={activePage === 'chats' && Boolean(selectedChat) && !selectedChatBlocked}
        onCallStart={() => setShowChatActionsMenu(false)}
      />

      <nav className="liquid-nav" aria-label="основное меню">
        {showQuickMenu && (
          <>
            <button
              type="button"
              className="quick-menu-scrim"
              aria-label="закрыть меню"
              onClick={() => setShowQuickMenu(false)}
            />
            <div className="mobile-quick-menu" role="menu" aria-label="разделы rhythm">
              <button type="button" role="menuitem" className={activePage === 'chats' ? 'active' : ''} onClick={() => navigateFromQuickMenu('chats')}><span>▤</span><strong>чаты</strong></button>
              <button type="button" role="menuitem" className={activePage === 'search' ? 'active' : ''} onClick={() => navigateFromQuickMenu('search')}><span>⌕</span><strong>поиск</strong></button>
              <button type="button" role="menuitem" className={activePage === 'community' ? 'active' : ''} onClick={() => navigateFromQuickMenu('community')}><span>◈</span><strong>группы и каналы</strong></button>
              <button type="button" role="menuitem" className={activePage === 'settings' ? 'active' : ''} onClick={() => navigateFromQuickMenu('settings')}><span>⚙</span><strong>настройки</strong></button>
              <div className="quick-menu-divider" />
              <button type="button" role="menuitem" className="quick-menu-logout" onClick={() => { setShowQuickMenu(false); void handleLogout(); }}><span>↪</span><strong>выйти из аккаунта</strong></button>
            </div>
          </>
        )}
        <button
          type="button"
          className={`mobile-more-trigger ${showQuickMenu ? 'active' : ''}`}
          onClick={() => setShowQuickMenu((value) => !value)}
          aria-label={showQuickMenu ? 'закрыть меню' : 'открыть меню'}
          aria-expanded={showQuickMenu}
          aria-haspopup="menu"
          title="меню"
        >
          <span aria-hidden="true">···</span>
        </button>
      </nav>

      {viewedProfile && (
        <div
          className="public-profile-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setViewedProfile(null);
          }}
        >
          <section className="public-profile-modal" role="dialog" aria-modal="true" aria-label={`профиль ${displayName(viewedProfile)}`}>
            <button
              className="public-profile-close"
              type="button"
              onClick={() => setViewedProfile(null)}
              aria-label="закрыть профиль"
            >
              ×
            </button>
            <div className="public-profile-identity">
              <Avatar profile={viewedProfile} large online={onlineUserIds.includes(viewedProfile.id)} />
              <h2>{displayName(viewedProfile)}</h2>
              <span className="public-profile-username">@{viewedProfile.username}</span>
              <span className={`public-profile-presence ${onlineUserIds.includes(viewedProfile.id) ? 'online' : ''}`}>
                <i />{onlineUserIds.includes(viewedProfile.id)
                  ? 'в сети'
                  : formatLastSeen(lastSeenByUser[viewedProfile.id])}
              </span>
            </div>
            <div className="public-profile-bio">
              <span>о себе</span>
              <p>{viewedProfile.bio?.trim() || 'описание пока не добавлено'}</p>
            </div>
            <section className="public-profile-gifts" aria-label="подарки пользователя">
              <div className="public-profile-gifts-heading">
                <div><strong>подарки</strong><small>коллекция этого пользователя</small></div>
                <span>{viewedProfileGifts.length}</span>
              </div>
              {viewedProfileGiftsLoading ? (
                <p className="public-profile-gifts-state">загружаем подарки...</p>
              ) : viewedProfileGiftsError ? (
                <p className="public-profile-gifts-state">не удалось загрузить подарки</p>
              ) : viewedProfileGifts.length ? (
                <div className="public-profile-gifts-grid">
                  {viewedProfileGifts.map((gift) => (
                    <button
                      type="button"
                      className={`public-profile-gift-card rarity-${gift.rarity} ${gift.is_nft ? 'is-nft' : 'is-standard'}`}
                      key={gift.gift_id}
                      onClick={() => setGiftMessagePreview({
                        content: `🎁 ${gift.is_nft ? 'NFT-' : ''}подарок: ${gift.gift_icon} ${gift.gift_name}${gift.is_nft && gift.serial_number ? ` · #${gift.serial_number}` : ''}${gift.is_limited ? ' · лимитированная серия' : ''}${gift.message ? `\n${gift.message}` : ''}`,
                        sender: `@${gift.sender_username}`,
                        createdAt: gift.created_at,
                        mine: false,
                      })}
                    >
                      {gift.is_nft && <em>NFT</em>}
                      <strong>{gift.gift_icon}</strong>
                      <span>{gift.gift_name}</span>
                      <small>от @{gift.sender_username}</small>
                      {gift.is_nft && <small className="public-profile-gift-serial">#{gift.serial_number ?? '—'} · ур. {gift.level}/{gift.max_level}</small>}
                      {gift.message && <small className="public-profile-gift-note">{gift.message}</small>}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="public-profile-gifts-state">подарков на данный момент нету.</p>
              )}
            </section>
            <button
              className="public-profile-message"
              type="button"
              onClick={() => {
                const target = viewedProfile;
                setViewedProfile(null);
                void openDirectChat(target);
              }}
            >
              написать сообщение
            </button>
          </section>
        </div>
      )}

      {storyComposerOpen && (
        <div className="story-modal-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !storyBusy) setStoryComposerOpen(false);
        }}>
          <section className="story-modal" role="dialog" aria-modal="true" aria-labelledby="story-modal-title">
            <div className="story-modal-heading">
              <div>
                <span className="story-modal-kicker">RHYTHM STORIES</span>
                <h2 id="story-modal-title">новая история</h2>
              </div>
              <button type="button" className="story-close" onClick={() => setStoryComposerOpen(false)} disabled={storyBusy}>×</button>
            </div>
            <input
              ref={storyFileRef}
              className="visually-hidden"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"
              onChange={handleStoryFileChange}
            />
            <button type="button" className="story-file-picker" onClick={() => storyFileRef.current?.click()} disabled={storyBusy}>
              <span>＋</span>
              <strong>{storyFile ? storyFile.name : 'выбрать фото или видео'}</strong>
              <small>изображение или видео до 60 секунд, максимум 100 МБ</small>
            </button>
            <label className="story-caption-label">
              подпись
              <textarea value={storyCaption} onChange={(event) => setStoryCaption(event.target.value)} maxLength={500} rows={3} placeholder="добавь подпись к истории..." />
              <small>{storyCaption.length}/500</small>
            </label>
            <div className="story-expiry-control">
              <strong>сколько будет видна история?</strong>
              <div>
                <button type="button" className={storyDurationHours === 24 ? 'selected' : ''} onClick={() => setStoryDurationHours(24)}>24 часа</button>
                <button type="button" className={storyDurationHours === 48 ? 'selected' : ''} onClick={() => setStoryDurationHours(48)}>48 часов</button>
              </div>
            </div>
            <div className="story-modal-actions">
              <button type="button" className="story-cancel" onClick={() => setStoryComposerOpen(false)} disabled={storyBusy}>отмена</button>
              <button type="button" className="story-publish" onClick={() => void publishStory()} disabled={!storyFile || storyBusy}>
                {storyBusy ? 'публикуем...' : 'опубликовать историю'}
              </button>
            </div>
          </section>
        </div>
      )}

      {storyViewer && (
        <div className="story-viewer-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setStoryViewer(null);
        }}>
          <section className="story-viewer" role="dialog" aria-modal="true" aria-label="просмотр истории">
            <header className="story-viewer-header">
              <button
                className="story-viewer-profile"
                type="button"
                onClick={() => {
                  const author = storyViewer.author;
                  setStoryViewer(null);
                  openPublicProfile(author);
                }}
                aria-label={`открыть профиль ${displayName(storyViewer.author)}`}
              >
                <Avatar profile={storyViewer.author} online={onlineUserIds.includes(storyViewer.author.id)} />
                <span>
                  <strong>{displayName(storyViewer.author)}</strong>
                  <small>@{storyViewer.author.username} · до {new Date(storyViewer.expires_at).toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
                </span>
              </button>
              <button type="button" className="story-close" onClick={() => setStoryViewer(null)}>×</button>
            </header>
            <div className="story-viewer-media">
              {storyViewer.mediaUrl ? storyViewer.media_type === 'video' ? (
                <video src={storyViewer.mediaUrl} controls autoPlay playsInline />
              ) : (
                <img src={storyViewer.mediaUrl} alt="история" />
              ) : <span>медиафайл недоступен</span>}
            </div>
            {storyViewer.caption && <p className="story-viewer-caption">{storyViewer.caption}</p>}
            {storyViewer.user_id === session.user.id && (
              <button type="button" className="story-delete-button" onClick={() => void deleteOwnStory(storyViewer)}>удалить историю</button>
            )}
          </section>
        </div>
      )}
      {giftPickerOpen && createPortal(
        <div
          className="gift-picker-backdrop"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget && !giftBusy) { setGiftPickerOpen(false); setGiftRecipientTarget(null); } }}
        >
          <section className="gift-popover" role="dialog" aria-modal="true" aria-label="выбор подарка">
            <header className="gift-popover-heading">
              <div><strong>подарки</strong><small>{giftRecipientTarget?.isSelf ? 'подарок попадёт в твою коллекцию' : `получатель: @${giftRecipientTarget?.username ?? selectedChat?.partner.username ?? 'собеседник'} · добавь подпись`}</small></div>
              <span>★ {starBalance.toLocaleString('ru-RU')}</span>
              <button type="button" className="gift-popover-close" onClick={() => { setGiftPickerOpen(false); setGiftRecipientTarget(null); }} disabled={giftBusy} aria-label="закрыть">×</button>
            </header>
            <input value={giftMessage} onChange={(event) => setGiftMessage(event.target.value)} maxLength={160} placeholder="подпись к подарку (необязательно)" />
            <div className="gift-picker-section">
              <div className="gift-picker-section-title"><strong>обычные подарки</strong><small>без NFT и улучшений</small></div>
              <div className="gift-picker-grid">
                {giftCatalog.filter((gift) => !gift.is_nft).map((gift) => (
                  <button type="button" key={gift.id} className="gift-picker-card rarity-common" disabled={giftBusy}
                    onClick={() => { if (starBalance < gift.price) { setNotice(`не хватает ${ (gift.price - starBalance).toLocaleString('ru-RU') } звёзд`); return; } void sendRhythmGift(gift.id); }}>
                    <strong>{gift.icon}</strong><span>{gift.name}</span><small>★ {gift.price.toLocaleString('ru-RU')}</small>
                    {starBalance < gift.price && <small className="gift-shortage">не хватает {(gift.price - starBalance).toLocaleString('ru-RU')} ★</small>}
                  </button>
                ))}
              </div>
            </div>
            <div className="gift-picker-section nft-section">
              <div className="gift-picker-section-title"><strong>NFT-коллекция</strong><small>комета и лимитированные предметы</small></div>
              <div className="gift-picker-grid">
                {giftCatalog.filter((gift) => gift.is_nft).map((gift) => {
                  const soldOut = gift.is_limited && gift.max_supply !== null && gift.issued_count >= gift.max_supply;
                  const shortage = Math.max(0, gift.price - starBalance);
                  return (
                    <button type="button" key={gift.id}
                      className={`gift-picker-card rarity-${gift.rarity} ${gift.is_limited ? 'is-limited' : ''}`}
                      disabled={giftBusy || soldOut}
                      onClick={() => { if (shortage > 0) { setNotice(`для подарка «${gift.name}» не хватает ${shortage.toLocaleString('ru-RU')} звёзд`); return; } void sendRhythmGift(gift.id); }}>
                      <em>NFT</em><strong>{gift.icon}</strong><span>{gift.name}</span><small>★ {gift.price.toLocaleString('ru-RU')}</small>
                      {gift.is_limited && <small className="gift-edition-count">{gift.issued_count}/{gift.max_supply} выпущено</small>}
                      {shortage > 0 && !soldOut && <small className="gift-shortage">не хватает {shortage.toLocaleString('ru-RU')} ★</small>}
                      {soldOut && <small className="gift-sold-out">выпуск завершён</small>}
                    </button>
                  );
                })}
              </div>
            </div>
            {!giftCatalog.length && <p className="gift-empty-state">каталог подарков пока не загрузился. попробуй закрыть и открыть окно ещё раз.</p>}
            <p className="gift-picker-footnote">подпись увидит получатель. NFT можно улучшать до 5-го уровня.</p>
          </section>
        </div>,
        document.body,
      )}

      {giftMessagePreview && createPortal(
        <div className="gift-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setGiftMessagePreview(null); }}>
          <section className="gift-preview-modal" role="dialog" aria-modal="true" aria-label="подарок Rhythm">
            <button type="button" className="gift-preview-close" onClick={() => setGiftMessagePreview(null)} aria-label="закрыть">×</button>
            <div className="gift-preview-glow" />
            <div className="gift-preview-icon">{giftMessagePreview.content.split('\n')[0].replace(/^🎁\s*(?:NFT-)?подарок:\s*/i, '').trim().split(/\s+/)[0] || '✦'}</div>
            <span className="gift-preview-kicker">RHYTHM GIFT</span>
            <h2>{giftMessagePreview.content.split('\n')[0].replace(/^🎁\s*(?:NFT-)?подарок:\s*/i, '').trim().replace(/^\S+\s*/, '')}</h2>
            {giftMessagePreview.content.includes('NFT-подарок') && <span className="gift-preview-nft">NFT · КОЛЛЕКЦИОННЫЙ ПРЕДМЕТ</span>}
            {giftMessagePreview.content.split('\n').slice(1).join('\n').trim() && (
              <p className="gift-preview-note">{giftMessagePreview.content.split('\n').slice(1).join('\n').trim()}</p>
            )}
            <div className="gift-preview-meta"><span>отправитель</span><strong>{giftMessagePreview.sender}</strong></div>
            <small className="gift-preview-date">{formatDate(giftMessagePreview.createdAt)}</small>
            <button type="button" className="gift-preview-done" onClick={() => setGiftMessagePreview(null)}>закрыть</button>
          </section>
        </div>,
        document.body,
      )}

    </main>
  );
}

// -----------------------------------------------------------------------------
// Дополнительные функции Rhythm: голосовые, видеокружки, звонки, группы и каналы
// -----------------------------------------------------------------------------

export type RhythmMediaMessage = {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  message_type: string;
  created_at: string;
  media_path?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
  duration_seconds?: number | null;
};

type RecorderKind = 'voice' | 'video_note';

type ProfileSummary = {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
};

type GroupSummary = {
  id: string;
  title: string;
  created_at: string;
  memberCount: number;
  myRole: 'owner' | 'admin' | 'member';
};

type ChannelSummary = {
  id: string;
  title: string;
  slug: string;
  description: string;
  owner_id: string;
  is_public: boolean;
  joined: boolean;
};

type GroupMessage = RhythmMediaMessage & {
  mediaUrl?: string | null;
};

type ChannelPost = {
  id: string;
  channel_id: string;
  author_id: string;
  post_type: string;
  content: string;
  created_at: string;
  author?: ProfileSummary;
};

function makeError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function formatDuration(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function MessageAttachment({
  message,
}: {
  message: RhythmMediaMessage;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    async function loadMedia() {
      if (!message.media_path) {
        setError('медиафайл не найден');
        return;
      }

      const { data, error: signedError } = await supabase.storage
        .from('chat-media')
        .createSignedUrl(message.media_path, 3600);

      if (!active) return;

      if (signedError) {
        setError(signedError.message);
      } else {
        setUrl(data.signedUrl);
      }
    }

    void loadMedia();
    return () => {
      active = false;
    };
  }, [message.media_path]);

  if (error) return <span className="media-error">{error}</span>;
  if (!url) return <span className="media-loading">загружаем вложение...</span>;

  if (message.message_type === 'voice') {
    return (
      <div className="voice-attachment">
        <span className="attachment-icon">♫</span>
        <div className="attachment-main">
          <strong>голосовое сообщение</strong>
          <audio controls preload="metadata" src={url} />
        </div>
        {message.duration_seconds ? (
          <small>{formatDuration(message.duration_seconds)}</small>
        ) : null}
      </div>
    );
  }

  if (message.message_type === 'video_note') {
    return (
      <div className="video-note-attachment">
        <video controls playsInline preload="metadata" src={url} />
        <span>видеокружок · {formatDuration(message.duration_seconds ?? 0)}</span>
      </div>
    );
  }

  if (message.message_type === 'video' || message.mime_type?.startsWith('video/')) {
    return <div className="video-file-attachment"><video controls playsInline preload="metadata" src={url} /><small>видеофайл</small></div>;
  }

  if (message.mime_type?.startsWith('image/')) {
    return (
      <div className="image-attachment-wrap">
        <img
          className={`image-attachment ${message.mime_type === 'image/gif' ? 'animated-gif' : ''}`}
          src={url}
          alt={message.mime_type === 'image/gif' ? 'GIF' : 'изображение'}
          loading="lazy"
        />
        {message.mime_type === 'image/gif' && <small className="gif-label">GIF</small>}
      </div>
    );
  }

  return <a className="media-download" href={url} target="_blank" rel="noreferrer">открыть вложение</a>;
}

export function AttachmentUploadButton({
  conversationId,
  userId,
  disabled = false,
  onSent,
}: {
  conversationId: string;
  userId: string;
  disabled?: boolean;
  onSent: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function uploadAttachment(file: File) {
    setError('');
    if (!file.size) { setError('файл пустой'); return; }
    if (file.size > 100 * 1024 * 1024) { setError('файл не должен превышать 100 МБ'); return; }
    const mimeType = file.type || 'application/octet-stream';
    const messageType = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : 'file';
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'attachment';
    const unique = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const path = `${conversationId}/${userId}/${unique}-${safeName}`;
    setBusy(true);
    try {
      const { error: uploadError } = await supabase.storage.from('chat-media').upload(path, file, {
        contentType: mimeType,
        cacheControl: '3600',
        upsert: false,
      });
      if (uploadError) throw uploadError;
      const { error: messageError } = await supabase.from('messages').insert({
        conversation_id: conversationId,
        sender_id: userId,
        message_type: messageType,
        content: '',
        media_path: path,
        mime_type: mimeType,
        file_size: file.size,
      });
      if (messageError) {
        await supabase.storage.from('chat-media').remove([path]);
        throw messageError;
      }
      onSent();
    } catch (uploadError) {
      setError(makeError(uploadError, 'не удалось отправить вложение'));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <div className="gif-upload-control attachment-upload-control">
      <input ref={inputRef} className="visually-hidden" type="file" accept="image/*,video/*,.pdf,.txt,.doc,.docx,.zip,.7z,.rar,.mp3,.wav,.ogg" onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void uploadAttachment(file);
      }} />
      <button type="button" className="gif-upload-button attachment-button" disabled={disabled || busy} onClick={() => inputRef.current?.click()} title="прикрепить файл" aria-label="прикрепить файл">
        {busy ? '…' : '⌁'}
      </button>
      {error && <span className="gif-upload-error">{error}</span>}
    </div>
  );
}

export function GifUploadButton({
  conversationId,
  userId,
  disabled = false,
  onSent,
}: {
  conversationId: string;
  userId: string;
  disabled?: boolean;
  onSent: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function uploadGif(file: File) {
    setError('');
    if (file.type !== 'image/gif' && !file.name.toLowerCase().endsWith('.gif')) {
      setError('выбери файл GIF');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError('GIF не должен превышать 20 МБ');
      return;
    }
    if (!file.size) {
      setError('файл пустой');
      return;
    }

    setBusy(true);
    let uploadedPath: string | null = null;

    try {
      const unique = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const path = `${conversationId}/${userId}/${unique}.gif`;

      const { error: uploadError } = await supabase.storage
        .from('chat-media')
        .upload(path, file, {
          contentType: 'image/gif',
          cacheControl: '3600',
          upsert: false,
        });
      if (uploadError) throw uploadError;
      uploadedPath = path;

      const { error: messageError } = await supabase.from('messages').insert({
        conversation_id: conversationId,
        sender_id: userId,
        message_type: 'image',
        content: '',
        media_path: path,
        mime_type: 'image/gif',
        file_size: file.size,
      });
      if (messageError) throw messageError;

      onSent();
    } catch (uploadError) {
      if (uploadedPath) {
        await supabase.storage.from('chat-media').remove([uploadedPath]);
      }
      setError(makeError(uploadError, 'не удалось отправить GIF'));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <div className="gif-upload-control">
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        accept="image/gif,.gif"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void uploadGif(file);
        }}
      />
      <button
        type="button"
        className="gif-upload-button"
        disabled={disabled || busy}
        onClick={() => inputRef.current?.click()}
        title="отправить GIF с устройства"
      >
        {busy ? '…' : 'GIF'}
      </button>
      {error && <span className="gif-upload-error">{error}</span>}
    </div>
  );
}

export function RecorderControls({
  conversationId,
  userId,
  disabled = false,
  onSent,
}: {
  conversationId: string;
  userId: string;
  disabled?: boolean;
  onSent: () => void;
}) {
  const [recording, setRecording] = useState<RecorderKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [recorderError, setRecorderError] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const kindRef = useRef<RecorderKind | null>(null);
  const cancelRequestedRef = useRef(false);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setElapsed(seconds);
      if (recording === 'video_note' && seconds >= 60) {
        recorderRef.current?.stop();
      }
      if (recording === 'voice' && seconds >= 600) {
        recorderRef.current?.stop();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    return () => {
      try {
        const recorder = recorderRef.current;
        if (recorder?.state === 'recording') {
          // Leaving the chat cancels an unfinished recording instead of sending it.
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.stop();
        }
      } catch {
        // The media stream is still stopped below.
      }
      stopTracks();
    };
  }, [stopTracks]);

  async function uploadRecording(blob: Blob, kind: RecorderKind, duration: number) {
    if (!blob.size) throw new Error('запись получилась пустой');
    if (blob.size > 100 * 1024 * 1024) throw new Error('файл превышает лимит 100 МБ');

    const mimeType = blob.type || (kind === 'voice' ? 'audio/webm' : 'video/webm');
    const extension = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'mp4' : 'webm';
    const unique = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const path = `${conversationId}/${userId}/${unique}.${extension}`;

    const { error: uploadError } = await supabase.storage
      .from('chat-media')
      .upload(path, blob, {
        contentType: mimeType,
        cacheControl: '3600',
        upsert: false,
      });

    if (uploadError) throw uploadError;

    const { error: messageError } = await supabase.from('messages').insert({
      conversation_id: conversationId,
      sender_id: userId,
      message_type: kind,
      content: '',
      media_path: path,
      mime_type: mimeType,
      file_size: blob.size,
      duration_seconds: Math.max(1, Math.min(600, duration)),
    });

    if (messageError) {
      await supabase.storage.from('chat-media').remove([path]);
      throw messageError;
    }

    onSent();
  }

  async function startRecording(kind: RecorderKind) {
    setRecorderError('');

    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setRecorderError('браузер не поддерживает запись аудио или видео');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia(
        kind === 'voice'
          ? { audio: true }
          : {
              audio: true,
              video: {
                facingMode: 'user',
                width: { ideal: 480 },
                height: { ideal: 480 },
              },
            },
      );

      streamRef.current = stream;
      chunksRef.current = [];
      kindRef.current = kind;
      startedAtRef.current = Date.now();
      cancelRequestedRef.current = false;
      setElapsed(0);

      const candidates = kind === 'voice'
        ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
        : ['video/webm;codecs=vp8,opus', 'video/webm'];
      const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onerror = () => {
        setRecorderError('ошибка записи. проверь разрешения браузера');
        setRecording(null);
        stopTracks();
      };

      recorder.onstop = async () => {
        const duration = Math.max(1, Math.min(kindRef.current === 'video_note' ? 60 : 600, Math.round((Date.now() - startedAtRef.current) / 1000)));
        const activeKind = kindRef.current ?? kind;
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || (activeKind === 'voice' ? 'audio/webm' : 'video/webm'),
        });

        setRecording(null);
        stopTracks();
        if (cancelRequestedRef.current) {
          cancelRequestedRef.current = false;
          setElapsed(0);
          chunksRef.current = [];
          recorderRef.current = null;
          kindRef.current = null;
          return;
        }

        setBusy(true);
        try {
          await uploadRecording(blob, activeKind, duration);
        } catch (error) {
          setRecorderError(makeError(error, 'не удалось отправить запись'));
        } finally {
          setBusy(false);
          setElapsed(0);
          chunksRef.current = [];
          recorderRef.current = null;
          kindRef.current = null;
        }
      };

      recorder.start(500);
      setRecording(kind);
    } catch (error) {
      stopTracks();
      setRecorderError(makeError(error, 'не удалось получить доступ к микрофону или камере'));
    }
  }

  function stopRecording() {
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    }
  }

  function cancelRecording() {
    cancelRequestedRef.current = true;
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    } else {
      setRecording(null);
      setElapsed(0);
      chunksRef.current = [];
      stopTracks();
      recorderRef.current = null;
      kindRef.current = null;
      cancelRequestedRef.current = false;
    }
  }

  return (
    <div className="recorder-controls">
      {recording ? (
        <div className={`recording-status recording-status-${recording}`} aria-live="polite">
          <span className="recording-orb"><span className="recording-dot" /></span>
          <span className="recording-meta"><small>{recording === 'voice' ? 'запись голоса' : 'видеокружок'}</small><strong>{formatDuration(elapsed)}</strong></span>
          <button type="button" className="record-cancel" onClick={cancelRecording} aria-label="отменить запись" title="отменить" >×</button>
          <button type="button" className="record-stop" onClick={stopRecording} aria-label="остановить запись и отправить" title="остановить и отправить" ><span>✓</span></button>
        </div>
      ) : (
        <>
          <button type="button" className="media-tool-button media-tool-icon" aria-label="записать голосовое сообщение" title="голосовое сообщение" disabled={disabled || busy} onClick={() => void startRecording('voice')}>
            {busy ? '…' : '♩'}
          </button>
          <button type="button" className="media-tool-button media-tool-icon" aria-label="записать видеокружок" title="видеокружок" disabled={disabled || busy} onClick={() => void startRecording('video_note')}>
            ◉
          </button>
        </>
      )}
      {recorderError && <span className="recorder-error">{recorderError}</span>}
    </div>
  );
}

type CallSignal = {
  id: string;
  call_id: string;
  sender_id: string;
  target_id: string;
  signal_type: 'offer' | 'answer' | 'ice' | 'hangup';
  payload: any;
};

type IncomingCall = {
  id: string;
  peerId: string;
  peerName: string;
  type: 'audio' | 'video';
  offer: RTCSessionDescriptionInit;
};

type ActiveCall = {
  id: string;
  peerId: string;
  peerName: string;
  type: 'audio' | 'video';
  status: 'calling' | 'connecting' | 'active';
};

export function CallCenter({
  userId,
  conversationId,
  peerId,
  peerName,
  canCall,
  onCallStart,
}: {
  userId: string;
  conversationId?: string | null;
  peerId?: string | null;
  peerName?: string;
  canCall: boolean;
  onCallStart?: () => void;
}) {
  const [incoming, setIncoming] = useState<IncomingCall | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [callError, setCallError] = useState('');
  const [callBusy, setCallBusy] = useState(false);
  const [callLauncherHost, setCallLauncherHost] = useState<HTMLElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const incomingRef = useRef<IncomingCall | null>(null);
  const iceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const signalHandlerRef = useRef<(signal: CallSignal) => Promise<void>>(async () => undefined);

  useEffect(() => {
    setCallLauncherHost(typeof document === 'undefined' ? null : document.getElementById('rhythm-call-actions'));
  }, [canCall, conversationId, activeCall, incoming]);

  useEffect(() => { activeCallRef.current = activeCall; }, [activeCall]);
  useEffect(() => { incomingRef.current = incoming; }, [incoming]);

  const cleanup = useCallback(() => {
    pcRef.current?.close();
    pcRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setRemoteStream(null);
    activeCallRef.current = null;
    incomingRef.current = null;
    setActiveCall(null);
    setIncoming(null);
    iceQueueRef.current = [];
  }, []);

  const sendSignal = useCallback(async (
    callId: string,
    targetId: string,
    signalType: CallSignal['signal_type'],
    payload: any = {},
  ) => {
    const { error } = await supabase.from('call_signals').insert({
      call_id: callId,
      sender_id: userId,
      target_id: targetId,
      signal_type: signalType,
      payload,
    });
    if (error) throw error;
  }, [userId]);

  const createPeer = useCallback((callId: string, targetId: string, stream: MediaStream) => {
    const turnUrls = (import.meta.env.VITE_TURN_URLS as string | undefined)?.split(',').map((url) => url.trim()).filter(Boolean) ?? [];
    const turnUsername = import.meta.env.VITE_TURN_USERNAME as string | undefined;
    const turnCredential = import.meta.env.VITE_TURN_CREDENTIAL as string | undefined;
    const iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
    if (turnUrls.length && turnUsername && turnCredential) {
      iceServers.push({ urls: turnUrls, username: turnUsername, credential: turnCredential });
    }
    const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: 'all' });

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pc.ontrack = (event) => {
      if (event.streams[0]) setRemoteStream(event.streams[0]);
      else {
        const received = new MediaStream([event.track]);
        setRemoteStream((current) => {
          if (current) {
            current.addTrack(event.track);
            return new MediaStream(current.getTracks());
          }
          return received;
        });
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        void sendSignal(callId, targetId, 'ice', event.candidate.toJSON()).catch((error) => {
          setCallError(makeError(error, 'не удалось отправить ICE-кандидат'));
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setActiveCall((current) => current ? { ...current, status: 'active' } : current);
      } else if (pc.connectionState === 'failed') {
        setCallError('не удалось установить соединение. возможно, сети нужен TURN-сервер');
      }
    };

    pcRef.current = pc;
    return pc;
  }, [sendSignal]);

  const applyQueuedIce = useCallback(async () => {
    const pc = pcRef.current;
    if (!pc?.remoteDescription) return;
    const pending = [...iceQueueRef.current];
    iceQueueRef.current = [];
    for (const candidate of pending) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale ICE candidates from a closed or replaced connection.
      }
    }
  }, []);

  const handleSignal = useCallback(async (signal: CallSignal) => {
    if (signal.signal_type === 'offer') {
      if (activeCallRef.current || incomingRef.current) return;

      const { data: call } = await supabase
        .from('call_sessions')
        .select('id, call_type, status')
        .eq('id', signal.call_id)
        .maybeSingle();

      if (!call || call.status !== 'ringing') return;

      const { data: profile } = await supabase
        .from('profiles')
        .select('id, username, display_name')
        .eq('id', signal.sender_id)
        .maybeSingle();

      const name = profile?.display_name && profile.display_name !== 'user'
        ? profile.display_name
        : profile?.username ?? 'пользователь';

      setIncoming({
        id: signal.call_id,
        peerId: signal.sender_id,
        peerName: name,
        type: call.call_type as 'audio' | 'video',
        offer: signal.payload as RTCSessionDescriptionInit,
      });
      return;
    }

    if (signal.signal_type === 'answer') {
      const current = activeCallRef.current;
      if (!current || current.id !== signal.call_id || !pcRef.current) return;

      try {
        await pcRef.current.setRemoteDescription(
          new RTCSessionDescription(signal.payload as RTCSessionDescriptionInit),
        );
        await applyQueuedIce();
        setActiveCall((value) => value ? { ...value, status: 'connecting' } : value);
      } catch (error) {
        setCallError(makeError(error, 'не удалось принять ответ на звонок'));
      }
      return;
    }

    if (signal.signal_type === 'ice') {
      const current = activeCallRef.current;
      const waiting = incomingRef.current;
      if ((current && current.id !== signal.call_id) || (waiting && waiting.id !== signal.call_id)) return;
      const candidate = signal.payload as RTCIceCandidateInit;
      if (!current || !pcRef.current?.remoteDescription) {
        iceQueueRef.current.push(candidate);
        return;
      }
      const pc = pcRef.current;
      if (!pc?.remoteDescription) {
        iceQueueRef.current.push(candidate);
        return;
      }
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        iceQueueRef.current.push(candidate);
      }
      return;
    }

    if (signal.signal_type === 'hangup') {
      if (activeCallRef.current?.id === signal.call_id || incomingRef.current?.id === signal.call_id) {
        cleanup();
      }
    }
  }, [applyQueuedIce, cleanup]);

  useEffect(() => {
    signalHandlerRef.current = handleSignal;
  }, [handleSignal]);

  // This listener stays mounted for the whole signed-in app, not only while a chat is open.
  useEffect(() => {
    return () => {
      pcRef.current?.close();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const channel = supabase
      .channel(`rhythm-call-signals-${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'call_signals',
          filter: `target_id=eq.${userId}`,
        },
        (payload) => {
          void signalHandlerRef.current(payload.new as CallSignal);
        },
      )
      .subscribe();

    return () => { void supabase.removeChannel(channel); };
  }, [userId]);

  useEffect(() => {
    if (!remoteStream) return;
    const video = document.getElementById('rhythm-remote-video') as HTMLVideoElement | null;
    if (video) video.srcObject = remoteStream;
    const audio = document.getElementById('rhythm-remote-audio') as HTMLAudioElement | null;
    if (audio) audio.srcObject = remoteStream;
  }, [remoteStream, activeCall]);

  useEffect(() => {
    if (!localStream) return;
    const video = document.getElementById('rhythm-local-video') as HTMLVideoElement | null;
    if (video) video.srcObject = localStream;
  }, [localStream, activeCall]);

  async function getCallStream(type: 'audio' | 'video') {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('браузер не поддерживает звонки. открой сайт по HTTPS');
    }
    return navigator.mediaDevices.getUserMedia({
      audio: true,
      video: type === 'video' ? { facingMode: 'user' } : false,
    });
  }

  async function startCall(type: 'audio' | 'video') {
    if (!conversationId || !peerId || !canCall || callBusy) return;
    onCallStart?.();
    setCallBusy(true);
    setCallError('');
    let createdCallId: string | null = null;

    try {
      const { data: members, error: membersError } = await supabase
        .from('conversation_members')
        .select('user_id')
        .eq('conversation_id', conversationId);
      if (membersError) throw membersError;
      const others = (members ?? []).filter((member) => member.user_id !== userId);
      if (others.length !== 1 || others[0].user_id !== peerId) {
        throw new Error('звонки сейчас доступны только в личных диалогах');
      }

      const stream = await getCallStream(type);
      localStreamRef.current = stream;
      setLocalStream(stream);

      const { data: callId, error: callError } = await supabase.rpc('start_call', {
        p_conversation_id: conversationId,
        p_call_type: type,
      });
      if (callError) throw callError;

      const id = callId as string;
      createdCallId = id;
      const outgoing: ActiveCall = {
        id,
        peerId,
        peerName: peerName ?? 'собеседник',
        type,
        status: 'calling',
      };
      activeCallRef.current = outgoing;
      setActiveCall(outgoing);
      const pc = createPeer(id, peerId, stream);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal(id, peerId, 'offer', { type: offer.type, sdp: offer.sdp ?? '' });

    } catch (error) {
      if (createdCallId) {
        await supabase.rpc('end_call', { p_call_id: createdCallId });
      }
      cleanup();
      setCallError(makeError(error, 'не удалось начать звонок'));
    } finally {
      setCallBusy(false);
    }
  }

  async function acceptCall() {
    const call = incoming;
    if (!call || callBusy) return;
    setCallBusy(true);
    setCallError('');

    try {
      const stream = await getCallStream(call.type);
      localStreamRef.current = stream;
      setLocalStream(stream);

      const { error: acceptError } = await supabase.rpc('accept_call', {
        p_call_id: call.id,
      });
      if (acceptError) throw acceptError;

      const pc = createPeer(call.id, call.peerId, stream);
      await pc.setRemoteDescription(new RTCSessionDescription(call.offer));
      await applyQueuedIce();

      const accepted: ActiveCall = {
        id: call.id,
        peerId: call.peerId,
        peerName: call.peerName,
        type: call.type,
        status: 'connecting',
      };
      activeCallRef.current = accepted;
      setActiveCall(accepted);
      setIncoming(null);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendSignal(call.id, call.peerId, 'answer', {
        type: answer.type,
        sdp: answer.sdp ?? '',
      });

    } catch (error) {
      setCallError(makeError(error, 'не удалось принять звонок'));
      await supabase.rpc('decline_call', { p_call_id: call.id });
      cleanup();
    } finally {
      setCallBusy(false);
    }
  }

  async function declineCall() {
    if (!incoming) return;
    const call = incoming;
    await supabase.rpc('decline_call', { p_call_id: call.id });
    try { await sendSignal(call.id, call.peerId, 'hangup'); } catch { /* call already declined */ }
    cleanup();
  }

  async function endCall() {
    const call = activeCall;
    if (!call) return;
    try { await sendSignal(call.id, call.peerId, 'hangup'); } catch { /* continue cleanup */ }
    await supabase.rpc('end_call', { p_call_id: call.id });
    cleanup();
  }

  return (
    <>
      {canCall && !activeCall && !incoming && callLauncherHost && createPortal(
        <div className="call-launcher">
          <button type="button" aria-label="аудиозвонок" title="аудиозвонок" disabled={callBusy} onClick={() => void startCall('audio')}>
            <span>☎</span><strong>аудиозвонок</strong>
          </button>
          <button type="button" aria-label="видеозвонок" title="видеозвонок" disabled={callBusy} onClick={() => void startCall('video')}>
            <span>◉</span><strong>видеозвонок</strong>
          </button>
        </div>,
        callLauncherHost,
      )}

      {callError && (
        <div className="call-error-banner">
          <span>{callError}</span>
          <button type="button" onClick={() => setCallError('')}>×</button>
        </div>
      )}

      {incoming && !activeCall && (
        <div className="call-backdrop">
          <div className="call-dialog">
            <div className="call-orb">{incoming.type === 'video' ? '◉' : '☎'}</div>
            <span className="call-kicker">ВХОДЯЩИЙ ЗВОНОК</span>
            <h2>{incoming.peerName}</h2>
            <p>{incoming.type === 'video' ? 'видеозвонок' : 'аудиозвонок'}</p>
            <div className="call-actions">
              <button type="button" className="call-accept" disabled={callBusy} onClick={() => void acceptCall()}>
                принять
              </button>
              <button type="button" className="call-decline" disabled={callBusy} onClick={() => void declineCall()}>
                отклонить
              </button>
            </div>
          </div>
        </div>
      )}

      {activeCall && (
        <div className="call-backdrop">
          <div className={`call-dialog active-call-dialog ${activeCall.type === 'video' ? 'video-call-dialog' : ''}`}>
            <div className="call-dialog-top">
              <span className="call-kicker">{activeCall.type === 'video' ? 'ВИДЕОЗВОНОК' : 'АУДИОЗВОНОК'}</span>
              <span className="call-state">{activeCall.status === 'calling' ? 'вызов...' : activeCall.status === 'connecting' ? 'соединяем...' : 'на связи'}</span>
            </div>
            <h2>{activeCall.peerName}</h2>
            {activeCall.type === 'video' ? (
              <div className="call-video-stage">
                <video id="rhythm-remote-video" autoPlay playsInline className="call-remote-video" />
                <video id="rhythm-local-video" autoPlay muted playsInline className="call-local-video" />
              </div>
            ) : (
              <>
                <div className="call-audio-orb">{activeCall.peerName.slice(0, 1).toUpperCase()}</div>
                <audio id="rhythm-remote-audio" autoPlay />
              </>
            )}
            <p>{activeCall.status === 'calling' ? 'ожидаем ответа собеседника' : 'соединение защищено транспортом WebRTC'}</p>
            <button type="button" className="call-hangup" onClick={() => void endCall()}>
              завершить звонок
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function RhythmCommunity({
  userId,
  initialSection = 'groups',
  initialGroupId = null,
  initialChannelId = null,
  onClose,
  onDataChanged,
}: {
  userId: string;
  initialSection?: 'groups' | 'channels';
  initialGroupId?: string | null;
  initialChannelId?: string | null;
  onClose?: () => void;
  onDataChanged?: () => void;
}) {
  const [section, setSection] = useState<'groups' | 'channels'>(initialSection);
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<GroupSummary | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<ChannelSummary | null>(null);
  const [groupMessages, setGroupMessages] = useState<GroupMessage[]>([]);
  const groupMessagesRef = useRef<GroupMessage[]>([]);
  groupMessagesRef.current = groupMessages;
  const [groupReceiptStatuses, setGroupReceiptStatuses] = useState<Record<string, MessageReceiptSummary>>({});
  const [groupTyping, setGroupTyping] = useState(false);
  const groupChannelRef = useRef<any>(null);
  const groupTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const groupTypingExpiryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [posts, setPosts] = useState<ChannelPost[]>([]);
  const [groupTitle, setGroupTitle] = useState('');
  const [groupUsernames, setGroupUsernames] = useState('');
  const [channelTitle, setChannelTitle] = useState('');
  const [channelSlug, setChannelSlug] = useState('');
  const [channelDescription, setChannelDescription] = useState('');
  const [composer, setComposer] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const groupEndRef = useRef<HTMLDivElement>(null);
  const [groupPinnedMessages, setGroupPinnedMessages] = useState<PinnedMessage[]>([]);
  const [groupPinBusyId, setGroupPinBusyId] = useState<string | null>(null);
  const [groupMessageDeleteBusyId, setGroupMessageDeleteBusyId] = useState<string | null>(null);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const loadGroups = useCallback(async () => {
    const { data: memberships, error: membershipError } = await supabase
      .from('conversation_members')
      .select('conversation_id, role')
      .eq('user_id', userId);
    if (membershipError) throw membershipError;

    const ids = [...new Set((memberships ?? []).map((row) => row.conversation_id))];
    if (!ids.length) {
      setGroups([]);
      setSelectedGroup(null);
      return;
    }

    const { data: conversationRows, error } = await supabase
      .from('conversations')
      .select('id, title, created_at')
      .in('id', ids)
      .eq('kind', 'group')
      .order('created_at', { ascending: false });
    if (error) throw error;

    const rows = conversationRows ?? [];
    const { data: memberRows, error: memberError } = await supabase
      .from('conversation_members')
      .select('conversation_id')
      .in('conversation_id', rows.map((row) => row.id));
    if (memberError) throw memberError;

    const counts = new Map<string, number>();
    for (const row of memberRows ?? []) {
      counts.set(row.conversation_id, (counts.get(row.conversation_id) ?? 0) + 1);
    }

    const list = rows.map((row) => ({
      id: row.id,
      title: row.title ?? 'группа без названия',
      created_at: row.created_at,
      memberCount: counts.get(row.id) ?? 0,
      myRole: ((memberships ?? []).find((membership) => membership.conversation_id === row.id)?.role ?? 'member') as GroupSummary['myRole'],
    }));

    setGroups(list);
    setSelectedGroup((current) => {
      if (current && list.some((item) => item.id === current.id)) {
        return list.find((item) => item.id === current.id) ?? null;
      }
      return list[0] ?? null;
    });
  }, [userId]);

  const loadChannels = useCallback(async () => {
    const { data: channelRows, error } = await supabase
      .from('channels')
      .select('id, title, slug, description, owner_id, is_public')
      .order('created_at', { ascending: false });
    if (error) throw error;

    const ids = (channelRows ?? []).map((row) => row.id);
    let joinedIds = new Set<string>();
    if (ids.length) {
      const { data: memberships, error: memberError } = await supabase
        .from('channel_members')
        .select('channel_id')
        .eq('user_id', userId)
        .in('channel_id', ids);
      if (memberError) throw memberError;
      joinedIds = new Set((memberships ?? []).map((row) => row.channel_id));
    }

    const list = (channelRows ?? []).map((row) => ({
      ...row,
      joined: joinedIds.has(row.id),
    }));
    setChannels(list);
    setSelectedChannel((current) => {
      if (current && list.some((item) => item.id === current.id)) {
        return list.find((item) => item.id === current.id) ?? null;
      }
      return list[0] ?? null;
    });
  }, [userId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([loadGroups(), loadChannels()])
      .catch((error) => {
        if (active) setNotice(makeError(error, 'не удалось загрузить сообщества'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [loadGroups, loadChannels]);

  useEffect(() => {
    if (!initialGroupId || !groups.length) return;
    const match = groups.find((group) => group.id === initialGroupId);
    if (match) setSelectedGroup(match);
  }, [initialGroupId, groups]);

  useEffect(() => {
    if (!initialChannelId || !channels.length) return;
    const match = channels.find((channel) => channel.id === initialChannelId);
    if (match) setSelectedChannel(match);
  }, [initialChannelId, channels]);

  const loadGroupMessages = useCallback(async (conversationId: string) => {
    const { data, error } = await supabase
      .from('messages')
      .select('id, conversation_id, sender_id, content, message_type, created_at, media_path, mime_type, file_size, duration_seconds')
      .eq('conversation_id', conversationId)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(100);
    if (error) throw error;

    const rawMessages = data ?? [];
    const incomingIds = rawMessages
      .filter((message) => message.sender_id !== userId)
      .map((message) => message.id);
    await markMessagesReceived(conversationId, incomingIds, true);

    const list = await Promise.all(rawMessages.map(async (message) => {
      let mediaUrl: string | null = null;
      if (message.media_path) {
        const { data: signed } = await supabase.storage
          .from('chat-media')
          .createSignedUrl(message.media_path, 3600);
        mediaUrl = signed?.signedUrl ?? null;
      }
      return { ...message, mediaUrl } as GroupMessage;
    }));
    setGroupMessages(list);
    try {
      const summaries = await fetchMessageReceiptSummaries(conversationId, list, userId);
      setGroupReceiptStatuses(summaries);
    } catch (receiptError) {
      console.warn('Rhythm group receipt summaries are unavailable:', receiptError);
      setGroupReceiptStatuses({});
    }
  }, [userId]);

  const loadGroupPins = useCallback(async (conversationId: string) => {
    const { data: pins, error } = await supabase
      .from('conversation_pins')
      .select('message_id, pinned_at')
      .eq('conversation_id', conversationId)
      .order('pinned_at', { ascending: false })
      .limit(10);
    if (error) {
      setNotice(`не удалось загрузить закрепы: ${error.message}`);
      setGroupPinnedMessages([]);
      return;
    }
    const rows = pins ?? [];
    if (!rows.length) {
      setGroupPinnedMessages([]);
      return;
    }
    const { data: messages, error: messageError } = await supabase
      .from('messages')
      .select('id, conversation_id, sender_id, content, message_type, created_at, deleted_at, media_path, mime_type, file_size, duration_seconds')
      .in('id', rows.map((pin: { message_id: string }) => pin.message_id))
      .is('deleted_at', null);
    if (messageError) {
      setNotice(messageError.message);
      return;
    }
    const map = new Map<string, Message>((((messages ?? []) as Message[]).map((message) => [message.id, message] as [string, Message])));
    setGroupPinnedMessages(rows.map((pin: { message_id: string; pinned_at: string }) => {
      const message = map.get(pin.message_id);
      return message ? { ...message, pinned_at: pin.pinned_at } : null;
    }).filter((item: PinnedMessage | null): item is PinnedMessage => Boolean(item)));
  }, []);

  async function toggleGroupPin(message: GroupMessage) {
    if (!selectedGroup || groupPinBusyId) return;
    setGroupPinBusyId(message.id);
    const isPinned = groupPinnedMessages.some((item) => item.id === message.id);
    const request = isPinned
      ? supabase.from('conversation_pins').delete().eq('conversation_id', selectedGroup.id).eq('message_id', message.id)
      : supabase.from('conversation_pins').insert({ conversation_id: selectedGroup.id, message_id: message.id, pinned_by: userId });
    const { error } = await request;
    if (error) setNotice(error.message);
    else await loadGroupPins(selectedGroup.id);
    setGroupPinBusyId(null);
  }

  async function deleteGroupMessage(message: GroupMessage) {
    if (!selectedGroup || groupMessageDeleteBusyId || message.sender_id !== userId) return;
    if (!window.confirm('удалить это сообщение у всех участников группы?')) return;
    setGroupMessageDeleteBusyId(message.id);
    const { error } = await supabase.from('messages')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', message.id)
      .eq('conversation_id', selectedGroup.id)
      .eq('sender_id', userId)
      .is('deleted_at', null);
    if (error) {
      setNotice(`не удалось удалить сообщение: ${error.message}`);
    } else {
      setGroupMessages((current) => current.filter((item) => item.id !== message.id));
      setGroupPinnedMessages((current) => current.filter((item) => item.id !== message.id));
      setNotice('сообщение удалено у участников группы');
      void loadGroupPins(selectedGroup.id);
    }
    setGroupMessageDeleteBusyId(null);
  }

  useEffect(() => {
    if (section !== 'groups' || !selectedGroup) {
      setGroupMessages([]);
      return;
    }

    void loadGroupMessages(selectedGroup.id).catch((error) => {
      setNotice(makeError(error, 'не удалось загрузить сообщения группы'));
    });
    void loadGroupPins(selectedGroup.id);

    const channel = supabase
      .channel(`rhythm-group-${selectedGroup.id}`, { config: { broadcast: { self: false } } })
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'messages',
        filter: `conversation_id=eq.${selectedGroup.id}`,
      }, () => { void loadGroupMessages(selectedGroup.id); })
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'conversation_pins',
        filter: `conversation_id=eq.${selectedGroup.id}`,
      }, () => { void loadGroupPins(selectedGroup.id); })
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'message_receipts',
        filter: `conversation_id=eq.${selectedGroup.id}`,
      }, () => {
        void fetchMessageReceiptSummaries(selectedGroup.id, groupMessagesRef.current, userId)
          .then(setGroupReceiptStatuses)
          .catch((receiptError) => console.warn('Rhythm group receipt refresh failed:', receiptError));
      })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        const typingPayload = payload as { user_id?: string; is_typing?: boolean };
        if (!typingPayload?.user_id || typingPayload.user_id === userId) return;
        setGroupTyping(Boolean(typingPayload.is_typing));
        if (groupTypingExpiryRef.current) clearTimeout(groupTypingExpiryRef.current);
        if (typingPayload.is_typing) {
          groupTypingExpiryRef.current = setTimeout(() => {
            setGroupTyping(false);
            groupTypingExpiryRef.current = null;
          }, 4200);
        } else {
          groupTypingExpiryRef.current = null;
        }
      })
      .subscribe();

    groupChannelRef.current = channel;
    return () => {
      if (groupTypingTimerRef.current) clearTimeout(groupTypingTimerRef.current);
      if (groupTypingExpiryRef.current) clearTimeout(groupTypingExpiryRef.current);
      void channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, is_typing: false } });
      if (groupChannelRef.current === channel) groupChannelRef.current = null;
      setGroupTyping(false);
      void supabase.removeChannel(channel);
    };
  }, [section, selectedGroup, loadGroupMessages, loadGroupPins]);

  const loadChannelPosts = useCallback(async (channelId: string) => {
    const { data, error } = await supabase
      .from('channel_posts')
      .select('id, channel_id, author_id, post_type, content, created_at')
      .eq('channel_id', channelId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;

    const rows = data ?? [];
    const authorIds = [...new Set(rows.map((row) => row.author_id))];
    const { data: profileRows, error: profileError } = authorIds.length
      ? await supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', authorIds)
      : { data: [], error: null };
    if (profileError) throw profileError;

    const profileMap = new Map((profileRows ?? []).map((profile) => [profile.id, profile]));
    setPosts(rows.map((row) => ({ ...row, author: profileMap.get(row.author_id) })));
  }, []);

  useEffect(() => {
    if (section !== 'channels' || !selectedChannel || !selectedChannel.joined) {
      setPosts([]);
      return;
    }

    void loadChannelPosts(selectedChannel.id).catch((error) => {
      setNotice(makeError(error, 'не удалось загрузить публикации'));
    });

    const channel = supabase
      .channel(`rhythm-channel-posts-${selectedChannel.id}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'channel_posts',
        filter: `channel_id=eq.${selectedChannel.id}`,
      }, () => { void loadChannelPosts(selectedChannel.id); })
      .subscribe();

    return () => { void supabase.removeChannel(channel); };
  }, [section, selectedChannel, loadChannelPosts]);

  useEffect(() => {
    groupEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [groupMessages]);

  function updateGroupComposer(value: string) {
    setComposer(value);
    const channel = groupChannelRef.current;
    if (!channel) return;
    if (groupTypingTimerRef.current) clearTimeout(groupTypingTimerRef.current);
    if (!value.trim()) {
      void channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, is_typing: false } });
      return;
    }
    void channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, is_typing: true } });
    groupTypingTimerRef.current = setTimeout(() => {
      void channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, is_typing: false } });
      groupTypingTimerRef.current = null;
    }, 1900);
  }

  async function deleteOrLeaveGroup() {
    if (!selectedGroup || busy) return;
    const owner = selectedGroup.myRole === 'owner';
    const prompt = owner
      ? 'удалить группу для всех участников? переписка группы тоже будет удалена.'
      : 'покинуть эту группу? она исчезнет из твоего списка.';
    if (!window.confirm(prompt)) return;

    setBusy(true);
    try {
      const { error } = await supabase.rpc(
        owner ? 'delete_group_conversation' : 'leave_group',
        { p_conversation_id: selectedGroup.id },
      );
      if (error) throw error;
      setSelectedGroup(null);
      setGroupMessages([]);
      setGroupPinnedMessages([]);
      await loadGroups();
      onDataChanged?.();
      setNotice(owner ? 'группа удалена' : 'ты покинул группу');
    } catch (error) {
      setNotice(makeError(error, 'не удалось удалить или покинуть группу'));
    } finally {
      setBusy(false);
    }
  }

  async function deleteOrLeaveChannel() {
    if (!selectedChannel || busy) return;
    const owner = selectedChannel.owner_id === userId;
    if (!owner && !selectedChannel.joined) return;
    const prompt = owner
      ? 'удалить канал и все его публикации для всех подписчиков?'
      : 'отписаться от этого канала?';
    if (!window.confirm(prompt)) return;

    setBusy(true);
    try {
      const { error } = await supabase.rpc(
        owner ? 'delete_channel' : 'leave_channel',
        { p_channel_id: selectedChannel.id },
      );
      if (error) throw error;
      setSelectedChannel(null);
      setPosts([]);
      await loadChannels();
      onDataChanged?.();
      setNotice(owner ? 'канал удалён' : 'ты отписался от канала');
    } catch (error) {
      setNotice(makeError(error, 'не удалось удалить или покинуть канал'));
    } finally {
      setBusy(false);
    }
  }

  async function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = groupTitle.trim();
    const usernames = [...new Set(groupUsernames.toLowerCase().split(/[\s,;]+/).map((item) => item.replace(/^@/, '')).filter(Boolean))];
    if (!title || !usernames.length) {
      setNotice('укажи название группы и хотя бы один username участника');
      return;
    }

    setBusy(true);
    setNotice('');
    try {
      const { data: profiles, error: searchError } = await supabase
        .from('profiles')
        .select('id, username')
        .in('username', usernames);
      if (searchError) throw searchError;
      const found = profiles ?? [];
      const missing = usernames.filter((name) => !found.some((profile) => profile.username === name));
      if (missing.length) throw new Error(`не найдены username: ${missing.map((name) => '@' + name).join(', ')}`);
      const memberIds = found.map((profile) => profile.id).filter((id) => id !== userId);
      if (!memberIds.length) throw new Error('добавь другого пользователя, а не только себя');

      const { data, error } = await supabase.rpc('create_group_conversation', {
        p_title: title,
        p_member_ids: memberIds,
      });
      if (error) throw error;

      setGroupTitle('');
      setGroupUsernames('');
      await loadGroups();
      const { data: created } = await supabase
        .from('conversations')
        .select('id, title, created_at')
        .eq('id', data)
        .maybeSingle();
      if (created) setSelectedGroup({ ...created, memberCount: memberIds.length + 1, myRole: 'owner' });
      setSection('groups');
      onDataChanged?.();
      setNotice('группа создана');
    } catch (error) {
      setNotice(makeError(error, 'не удалось создать группу'));
    } finally {
      setBusy(false);
    }
  }

  async function createChannel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = channelTitle.trim();
    const slug = channelSlug.trim().toLowerCase().replace(/^@/, '');
    if (!title || !/^[a-z0-9_]{3,32}$/.test(slug)) {
      setNotice('slug канала: 3–32 символа, латинские буквы, цифры и _');
      return;
    }

    setBusy(true);
    setNotice('');
    try {
      const { data, error } = await supabase.rpc('create_channel', {
        p_title: title,
        p_slug: slug,
        p_description: channelDescription.trim(),
        p_is_public: true,
      });
      if (error) throw error;
      setChannelTitle('');
      setChannelSlug('');
      setChannelDescription('');
      await loadChannels();
      const { data: channel } = await supabase
        .from('channels')
        .select('id, title, slug, description, owner_id, is_public')
        .eq('id', data)
        .maybeSingle();
      if (channel) setSelectedChannel({ ...channel, joined: true });
      setSection('channels');
      onDataChanged?.();
      setNotice('канал создан');
    } catch (error) {
      const message = makeError(error, 'не удалось создать канал');
      setNotice(message.includes('channel_slug_taken') ? 'этот адрес канала уже занят' : message);
    } finally {
      setBusy(false);
    }
  }

  async function joinChannel(channel: ChannelSummary) {
    setBusy(true);
    setNotice('');
    const { error } = await supabase.rpc('join_channel', { p_channel_id: channel.id });
    if (error) {
      setNotice(error.message);
    } else {
      await loadChannels();
      setSelectedChannel({ ...channel, joined: true });
      onDataChanged?.();
      setNotice('ты подписался на канал');
    }
    setBusy(false);
  }

  async function sendGroupMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = composer.trim();
    if (!content || !selectedGroup) return;
    setBusy(true);
    const { error } = await supabase.from('messages').insert({
      conversation_id: selectedGroup.id,
      sender_id: userId,
      message_type: 'text',
      content,
    });
    if (error) setNotice(error.message);
    else {
      setComposer('');
      if (groupTypingTimerRef.current) clearTimeout(groupTypingTimerRef.current);
      groupTypingTimerRef.current = null;
      void groupChannelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, is_typing: false } });
      await loadGroupMessages(selectedGroup.id);
    }
    setBusy(false);
  }

  async function sendChannelPost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = composer.trim();
    if (!content || !selectedChannel || !selectedChannel.joined) return;
    setBusy(true);
    const { error } = await supabase.from('channel_posts').insert({
      channel_id: selectedChannel.id,
      author_id: userId,
      post_type: 'text',
      content,
    });
    if (error) setNotice(error.message);
    else {
      setComposer('');
      await loadChannelPosts(selectedChannel.id);
    }
    setBusy(false);
  }

  async function addGroupMembers() {
    if (!selectedGroup) return;
    const usernames = [...new Set(groupUsernames.toLowerCase().split(/[\s,;]+/).map((item) => item.replace(/^@/, '')).filter(Boolean))];
    if (!usernames.length) {
      setNotice('введи username участников');
      return;
    }

    setBusy(true);
    try {
      const { data: profiles, error } = await supabase
        .from('profiles').select('id, username').in('username', usernames);
      if (error) throw error;
      const found = profiles ?? [];
      const missing = usernames.filter((name) => !found.some((profile) => profile.username === name));
      if (missing.length) throw new Error(`не найдены: ${missing.map((name) => '@' + name).join(', ')}`);

      const { error: addError } = await supabase.rpc('add_group_members', {
        p_conversation_id: selectedGroup.id,
        p_member_ids: found.map((profile) => profile.id),
      });
      if (addError) throw addError;
      setGroupUsernames('');
      await loadGroups();
      setNotice('участники добавлены');
    } catch (error) {
      setNotice(makeError(error, 'не удалось добавить участников'));
    } finally {
      setBusy(false);
    }
  }

  const currentGroup = selectedGroup;
  const currentChannel = selectedChannel;

  return (
    <div className="community-page">
      <div className="community-heading">
        <div>
          <span className="community-kicker">RHYTHM</span>
          <h1>{section === 'groups' ? 'группы' : 'каналы'}</h1>
          <p>пространства общения и публикаций</p>
        </div>
        <div className="community-heading-actions">
          <div className="community-switch">
            <button type="button" className={section === 'groups' ? 'active' : ''} onClick={() => setSection('groups')}>группы</button>
            <button type="button" className={section === 'channels' ? 'active' : ''} onClick={() => setSection('channels')}>каналы</button>
          </div>
          <button type="button" className="community-close-button" onClick={() => onClose?.()}>← назад к чатам</button>
        </div>
      </div>

      <div className="community-layout">
        <aside className="community-list-panel">
          {section === 'groups' ? (
            <>
              <form className="community-create-form" onSubmit={createGroup}>
                <strong>создать группу</strong>
                <input value={groupTitle} onChange={(event) => setGroupTitle(event.target.value)} placeholder="название группы" maxLength={80} required />
                <input value={groupUsernames} onChange={(event) => setGroupUsernames(event.target.value)} placeholder="username через запятую" required />
                <button type="submit" disabled={busy}>{busy ? 'создаём...' : 'создать группу'}</button>
              </form>
              <div className="community-items">
                {loading ? <p className="community-muted">загружаем...</p> : groups.length ? groups.map((group) => (
                  <button type="button" key={group.id} className={`community-item ${currentGroup?.id === group.id ? 'selected' : ''}`} onClick={() => setSelectedGroup(group)}>
                    <span className="community-item-avatar">♧</span>
                    <span><strong>{group.title}</strong><small>{group.memberCount} участников</small></span>
                  </button>
                )) : <p className="community-muted">пока нет групп. создай первую выше.</p>}
              </div>
            </>
          ) : (
            <>
              <form className="community-create-form" onSubmit={createChannel}>
                <strong>создать канал</strong>
                <input value={channelTitle} onChange={(event) => setChannelTitle(event.target.value)} placeholder="название канала" maxLength={80} required />
                <input value={channelSlug} onChange={(event) => setChannelSlug(event.target.value)} placeholder="адрес, например rhythm_news" maxLength={32} required />
                <input value={channelDescription} onChange={(event) => setChannelDescription(event.target.value)} placeholder="описание (необязательно)" maxLength={1000} />
                <button type="submit" disabled={busy}>{busy ? 'создаём...' : 'создать канал'}</button>
              </form>
              <div className="community-items">
                {loading ? <p className="community-muted">загружаем...</p> : channels.length ? channels.map((channel) => (
                  <button type="button" key={channel.id} className={`community-item ${currentChannel?.id === channel.id ? 'selected' : ''}`} onClick={() => setSelectedChannel(channel)}>
                    <span className="community-item-avatar">◈</span>
                    <span><strong>{channel.title}</strong><small>/{channel.slug} · {channel.joined ? 'подписан' : 'публичный'}</small></span>
                  </button>
                )) : <p className="community-muted">пока нет каналов. создай первый выше.</p>}
              </div>
            </>
          )}
        </aside>

        <section className="community-content">
          {section === 'groups' ? (
            currentGroup ? (
              <>
                <header className="community-content-header">
                  <div className="community-item-avatar large">♧</div>
                  <div><h2>{currentGroup.title}</h2><span>{currentGroup.memberCount} участников · группа</span></div>
                  <div className="community-header-actions">
                    <button type="button" className="community-danger-action" disabled={busy} onClick={() => void deleteOrLeaveGroup()}>
                      {currentGroup.myRole === 'owner' ? 'удалить группу' : 'покинуть группу'}
                    </button>
                  </div>
                </header>
                <div className="group-member-add">
                  <input value={groupUsernames} onChange={(event) => setGroupUsernames(event.target.value)} placeholder="username новых участников через запятую" />
                  <button type="button" disabled={busy} onClick={() => void addGroupMembers()}>добавить</button>
                </div>
                {groupPinnedMessages.length > 0 && (
                  <div className="pinned-messages-bar community-pinned-bar">
                    <div className="pinned-bar-label"><span>⌖</span> закреплённые сообщения</div>
                    <div className="pinned-bar-items">
                      {groupPinnedMessages.map((pinned) => (
                        <button key={pinned.id} type="button" className="pinned-message-chip" onClick={() => document.getElementById(`rhythm-group-message-${pinned.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                          {pinned.message_type === 'text' ? pinned.content.slice(0, 64) : pinned.mime_type === 'image/gif' ? 'GIF' : 'вложение'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="community-message-list">
                  {groupMessages.map((message) => {
                    const mine = message.sender_id === userId;
                    const isPinned = groupPinnedMessages.some((item) => item.id === message.id);
                    return (
                      <MessageActionSurface
                        key={message.id}
                        className={`community-message-action-surface ${mine ? 'mine' : ''}`}
                        isPinned={isPinned}
                        busy={groupPinBusyId === message.id || groupMessageDeleteBusyId === message.id}
                        canDelete={mine}
                        onTogglePin={() => { if (groupPinBusyId !== message.id) void toggleGroupPin(message); }}
                        onDelete={() => void deleteGroupMessage(message)}
                      >
                        <article
                          className={`community-message ${mine ? 'mine' : ''} ${isPinned ? 'message-is-pinned' : ''}`}
                          id={`rhythm-group-message-${message.id}`}
                        >
                          <div className="community-message-meta">
                            {mine ? 'ты' : 'участник'} · {formatDate(message.created_at)}
                            {mine && <MessageReceipt summary={groupReceiptStatuses[message.id]} />}
                          </div>
                          {message.message_type === 'text' ? <p>{message.content}</p> : <CommunityAttachment message={message} />}
                        </article>
                      </MessageActionSurface>
                    );
                  })}
                  {!groupMessages.length && <p className="community-muted centered">здесь пока нет сообщений. начни общение.</p>}
                  <div ref={groupEndRef} />
                </div>
                {groupTyping && <div className="community-typing-indicator">печатает...</div>}
                <form className="community-composer" onSubmit={(event) => void sendGroupMessage(event)}>
                  <RecorderControls conversationId={currentGroup.id} userId={userId} disabled={busy} onSent={() => void loadGroupMessages(currentGroup.id)} />
                  <GifUploadButton conversationId={currentGroup.id} userId={userId} disabled={busy} onSent={() => void loadGroupMessages(currentGroup.id)} />
                  <textarea
                    value={composer}
                    onChange={(event) => updateGroupComposer(event.target.value)}
                    onBlur={() => groupChannelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, is_typing: false } })}
                    placeholder="сообщение в группу..."
                    rows={1}
                  />
                  <button type="submit" disabled={busy || !composer.trim()}>отправить</button>
                </form>
              </>
            ) : <div className="community-empty"><span>♧</span><h2>групповые чаты</h2><p>создай группу или выбери существующую из списка.</p></div>
          ) : (
            currentChannel ? (
              <>
                <header className="community-content-header">
                  <div className="community-item-avatar large">◈</div>
                  <div><h2>{currentChannel.title}</h2><span>/{currentChannel.slug}</span></div>
                  {!currentChannel.joined && <button type="button" className="channel-join-button" disabled={busy} onClick={() => void joinChannel(currentChannel)}>подписаться</button>}
                  {currentChannel.joined && (
                    <button type="button" className="community-danger-action" disabled={busy} onClick={() => void deleteOrLeaveChannel()}>
                      {currentChannel.owner_id === userId ? 'удалить канал' : 'отписаться'}
                    </button>
                  )}
                </header>
                {currentChannel.description && <p className="channel-description">{currentChannel.description}</p>}
                <div className="channel-post-list">
                  {currentChannel.joined ? (
                    posts.length ? posts.map((post) => (
                      <article className="channel-post" key={post.id}>
                        <div className="channel-post-author">{post.author?.display_name || post.author?.username || 'автор'} <span>{formatDate(post.created_at)}</span></div>
                        <p>{post.content}</p>
                      </article>
                    )) : <p className="community-muted centered">в канале пока нет публикаций.</p>
                  ) : <div className="community-empty"><span>◈</span><h2>публичный канал</h2><p>подпишись, чтобы читать публикации.</p></div>}
                </div>
                {currentChannel.joined && currentChannel.owner_id === userId && (
                  <form className="community-composer" onSubmit={(event) => void sendChannelPost(event)}>
                    <textarea value={composer} onChange={(event) => setComposer(event.target.value)} placeholder="новая публикация..." rows={1} />
                    <button type="submit" disabled={busy || !composer.trim()}>опубликовать</button>
                  </form>
                )}
                {currentChannel.joined && currentChannel.owner_id !== userId && (
                  <p className="channel-readonly-note">публиковать могут владелец и администраторы канала</p>
                )}
              </>
            ) : <div className="community-empty"><span>◈</span><h2>каналы rhythm</h2><p>создай канал или выбери доступный из списка.</p></div>
          )}
        </section>
      </div>

      {notice && <div className="community-notice"><span>{notice}</span><button type="button" onClick={() => setNotice('')}>×</button></div>}
    </div>
  );
}

function CommunityAttachment({ message }: { message: GroupMessage }) {
  if (message.message_type === 'voice') {
    return message.mediaUrl
      ? <audio controls preload="metadata" src={message.mediaUrl} />
      : <span className="media-loading">голосовое сообщение</span>;
  }
  if (message.message_type === 'video_note') {
    return message.mediaUrl
      ? <video className="community-video-note" controls playsInline preload="metadata" src={message.mediaUrl} />
      : <span className="media-loading">видеокружок</span>;
  }
  if (message.mime_type?.startsWith('image/')) {
    return message.mediaUrl
      ? <img className="community-gif-image" src={message.mediaUrl} alt="GIF" loading="lazy" />
      : <span className="media-loading">GIF загружается...</span>;
  }
  return <p>вложение</p>;
}

