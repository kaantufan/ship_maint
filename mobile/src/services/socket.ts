import { io, Socket } from 'socket.io-client';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const SOCKET_URL = process.env.EXPO_PUBLIC_SOCKET_URL || 'https://api.neryth.app';

interface ServerToClientEvents {
  'comment:new': (data: CommentEvent) => void;
  'user:typing': (data: TypingEvent) => void;
  'workOrder:updated': (data: WorkOrderUpdateEvent) => void;
  'notification:new': (data: NotificationEvent) => void;
  'user:presence': (data: PresenceEvent) => void;
  connect: () => void;
  disconnect: (reason: string) => void;
  connect_error: (error: Error) => void;
}

interface ClientToServerEvents {
  'join:workorder': (workOrderId: string) => void;
  'leave:workorder': (workOrderId: string) => void;
  'comment:send': (data: SendCommentData) => void;
  'comment:typing': (data: TypingData) => void;
  'user:presence': (status: 'online' | 'away' | 'offline') => void;
  authenticate: (token: string) => void;
}

interface CommentEvent {
  id: string;
  workOrderId: string;
  content: string;
  userId: string;
  userName: string;
  createdAt: string;
  attachments?: Attachment[];
}

interface TypingEvent {
  workOrderId: string;
  userId: string;
  userName: string;
  isTyping: boolean;
}

interface WorkOrderUpdateEvent {
  id: string;
  status: string;
  assignedToId?: string;
  updatedBy: string;
  updatedAt: string;
}

interface NotificationEvent {
  id: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

interface PresenceEvent {
  userId: string;
  status: 'online' | 'away' | 'offline';
  lastSeen?: string;
}

interface SendCommentData {
  workOrderId: string;
  content: string;
  attachments?: Attachment[];
}

interface TypingData {
  workOrderId: string;
  isTyping: boolean;
}

interface Attachment {
  id: string;
  type: 'image' | 'file';
  url: string;
  name: string;
  size?: number;
}

export const SOCKET_EVENTS = Object.freeze({
  joinWorkOrder: 'join:workorder',
  leaveWorkOrder: 'leave:workorder',
  sendTyping: 'comment:typing',
  receiveTyping: 'user:typing',
} as const);

class SocketService {
  private socket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectDelay = 3000;
  private isConnecting = false;
  private currentWorkOrderId: string | null = null;

  async connect(): Promise<boolean> {
    if (this.socket?.connected) return true;
    if (this.isConnecting) return false;

    this.isConnecting = true;

    try {
      const token = await SecureStore.getItemAsync('access_token');
      if (!token) {
        console.error('No token available for socket connection');
        this.isConnecting = false;
        return false;
      }

      this.socket = io(SOCKET_URL, {
        transports: ['websocket', 'polling'],
        autoConnect: true,
        reconnection: true,
        reconnectionAttempts: this.maxReconnectAttempts,
        reconnectionDelay: this.reconnectDelay,
        reconnectionDelayMax: 10000,
        timeout: 20000,
        auth: { token },
        extraHeaders: {
          'x-platform': Platform.OS,
          'x-version': '2.0.0',
        },
      });

      this.setupEventHandlers();
      this.isConnecting = false;
      return true;
    } catch (error) {
      console.error('Socket connection error:', error);
      this.isConnecting = false;
      return false;
    }
  }

  private setupEventHandlers(): void {
    if (!this.socket) return;

    this.socket.on('connect', () => {
      console.log('Socket connected');
      this.reconnectAttempts = 0;

      // Rejoin current work order room if any
      if (this.currentWorkOrderId) {
        this.joinWorkOrder(this.currentWorkOrderId);
      }

      // Update presence
      this.updatePresence('online');
    });

    this.socket.on('disconnect', (reason) => {
      console.log('Socket disconnected:', reason);
      if (reason === 'io server disconnect') {
        // Server forced disconnect, try reconnect
        setTimeout(() => this.connect(), this.reconnectDelay);
      }
    });

    this.socket.on('connect_error', (error) => {
      console.error('Socket connection error:', error);
      this.reconnectAttempts++;

      if (this.reconnectAttempts >= this.maxReconnectAttempts) {
        console.error('Max reconnection attempts reached');
        this.disconnect();
      }
    });

    // Work order events
    this.socket.on('workOrder:updated', (data) => {
      console.log('Work order updated:', data);
      // Trigger store update or notification
    });

    // Notification events
    this.socket.on('notification:new', (data) => {
      console.log('New notification:', data);
      // Handle push notification
    });
  }

  disconnect(): void {
    if (this.socket) {
      this.updatePresence('offline');
      this.socket.disconnect();
      this.socket = null;
    }
  }

  isConnected(): boolean {
    return this.socket?.connected || false;
  }

  // Work Order Comments
  joinWorkOrder(workOrderId: string): void {
    if (!this.socket?.connected) return;
    this.currentWorkOrderId = workOrderId;
    this.socket.emit(SOCKET_EVENTS.joinWorkOrder, workOrderId);
  }

  leaveWorkOrder(workOrderId: string): void {
    if (!this.socket?.connected) return;
    if (this.currentWorkOrderId === workOrderId) {
      this.currentWorkOrderId = null;
    }
    this.socket.emit(SOCKET_EVENTS.leaveWorkOrder, workOrderId);
  }

  sendComment(data: SendCommentData): void {
    if (!this.socket?.connected) {
      throw new Error('Socket not connected');
    }
    this.socket.emit('comment:send', data);
  }

  sendTyping(workOrderId: string, isTyping: boolean): void {
    if (!this.socket?.connected) return;
    this.socket.emit(SOCKET_EVENTS.sendTyping, { workOrderId, isTyping });
  }

  onNewComment(callback: (data: CommentEvent) => void): void {
    this.socket?.on('comment:new', callback);
  }

  offNewComment(callback: (data: CommentEvent) => void): void {
    this.socket?.off('comment:new', callback);
  }

  onTyping(callback: (data: TypingEvent) => void): void {
    this.socket?.on(SOCKET_EVENTS.receiveTyping, callback);
  }

  offTyping(callback: (data: TypingEvent) => void): void {
    this.socket?.off(SOCKET_EVENTS.receiveTyping, callback);
  }

  // Presence
  updatePresence(status: 'online' | 'away' | 'offline'): void {
    this.socket?.emit('user:presence', status);
  }

  onPresence(callback: (data: PresenceEvent) => void): void {
    this.socket?.on('user:presence', callback);
  }

  // Notifications
  onNotification(callback: (data: NotificationEvent) => void): void {
    this.socket?.on('notification:new', callback);
  }

  offNotification(callback: (data: NotificationEvent) => void): void {
    this.socket?.off('notification:new', callback);
  }

  // Work Order Updates
  onWorkOrderUpdate(callback: (data: WorkOrderUpdateEvent) => void): void {
    this.socket?.on('workOrder:updated', callback);
  }

  offWorkOrderUpdate(callback: (data: WorkOrderUpdateEvent) => void): void {
    this.socket?.off('workOrder:updated', callback);
  }
}

export const socketService = new SocketService();
export type { CommentEvent, TypingEvent, WorkOrderUpdateEvent, NotificationEvent, Attachment };
