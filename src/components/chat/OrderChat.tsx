"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { RefreshCw, Send, User } from "lucide-react";
import { toast } from "sonner";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
  promiseWithTimeout,
} from "@/lib/net/fetch-with-timeout";

export default function OrderChat({ orderId }: { orderId: string }) {
  const [messages, setMessages] = useState<any[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const inFlightLoadRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastFetchedAtRef = useRef(0);
  const supabase = createClient();

  const loadChat = useCallback(
    async ({ showLoading = false }: { showLoading?: boolean } = {}) => {
      if (inFlightLoadRef.current) return;

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightLoadRef.current = true;

      if (showLoading && mountedRef.current) {
        setLoading(true);
      }

      try {
        const res = await fetchWithTimeout(`/api/orders/${orderId}/chat`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 8_000,
          timeoutMessage: "Chat took too long to load. Please retry.",
        });
        const json = await res.json().catch(() => ({}));
        if (!mountedRef.current || controller.signal.aborted) return;

        if (res.ok) {
          setMessages(Array.isArray(json.messages) ? json.messages : []);
          if (json.viewerUserId) setCurrentUserId(json.viewerUserId);
          setLoadError(null);
          lastFetchedAtRef.current = Date.now();
        } else {
          setLoadError(json.error || "Could not load chat messages.");
        }
      } catch (err) {
        if (isAbortError(err) || !mountedRef.current) return;
        setLoadError(getNetworkErrorMessage(err, "Could not load chat messages."));
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        inFlightLoadRef.current = false;
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [orderId]
  );

  useEffect(() => {
    mountedRef.current = true;
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    const setup = async () => {
      await loadChat({ showLoading: true });
      try {
        const {
          data: { session },
        } = await promiseWithTimeout(
          supabase.auth.getSession(),
          5_000,
          "Session check timed out."
        );
        if (!session && mountedRef.current) {
          // PIN staff sessions do not have a Supabase session, so poll API only when visible
          pollInterval = setInterval(() => {
            if (typeof document !== "undefined" && document.hidden) return;
            loadChat();
          }, 6000);
        }
      } catch {
        // Realtime channel remains active even if session lookup timed out
      }
    };

    setup();

    const channel = supabase
      .channel(`chat-${orderId}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "order_status_history",
        filter: `order_id=eq.${orderId}`
      }, (payload) => {
        if (!mountedRef.current) return;
        if (payload.new.from_status === "chat") {
          setMessages(prev => {
            if (prev.some(m => m.id === payload.new.id)) return prev;
            return [...prev, payload.new];
          });
        }
      })
      .subscribe();

    const handleResume = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (Date.now() - lastFetchedAtRef.current < 4_000) return;
      loadChat();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleResume);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", handleResume);
    }

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightLoadRef.current = false;
      if (pollInterval) clearInterval(pollInterval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleResume);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", handleResume);
      }
      supabase.removeChannel(channel);
    };
  }, [orderId, supabase, loadChat]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const sendMessage = async () => {
    if (!input.trim() || sending) return;
    const msg = input.trim();
    setInput("");
    setSending(true);

    try {
      const res = await fetchWithTimeout(`/api/orders/${orderId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg }),
        timeoutMs: 10_000,
        timeoutMessage: "Message delivery timed out. Please retry.",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Failed to send message");
      }
      if (mountedRef.current && json.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === json.message.id) ? prev : [...prev, json.message]
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        toast.error(getNetworkErrorMessage(err, "Failed to send message"));
        setInput(msg); // restore input
      }
    } finally {
      if (mountedRef.current) {
        setSending(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col h-[400px] border border-slate-200 rounded-2xl bg-white overflow-hidden animate-pulse">
        <div className="p-4 border-b border-slate-100 bg-slate-50 flex items-center gap-2">
          <div className="w-5 h-5 rounded-full bg-slate-200" />
          <div className="h-4 w-24 bg-slate-200 rounded" />
        </div>
        <div className="flex-1 p-4 space-y-3 bg-slate-50/50">
          <div className="h-10 w-48 bg-slate-200 rounded-2xl" />
          <div className="h-10 w-40 bg-blue-100 rounded-2xl ml-auto" />
          <div className="h-10 w-52 bg-slate-200 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[400px] border border-slate-200 rounded-2xl bg-white overflow-hidden">
      <div className="p-4 border-b border-slate-100 bg-slate-50 font-bold text-slate-700 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <User className="w-5 h-5 text-blue-500" />
          Order Chat
        </div>
        {loadError && (
          <button
            type="button"
            onClick={() => loadChat()}
            className="inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:text-red-700"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        )}
      </div>
      
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 flex flex-col gap-3 bg-slate-50/50">
        {loadError && messages.length === 0 ? (
          <div className="m-auto text-center space-y-3 px-4">
            <p className="text-sm font-semibold text-red-600">{loadError}</p>
            <button
              type="button"
              onClick={() => loadChat({ showLoading: true })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Chat
            </button>
          </div>
        ) : (
          <>
            {messages.length === 0 && (
              <div className="text-center text-slate-400 text-sm mt-10">No messages yet. Say hello!</div>
            )}
            {messages.map(msg => {
              const isMe = msg.changed_by === currentUserId;
              return (
                <div key={msg.id} className={`flex ${isMe ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] p-3 rounded-2xl text-sm ${isMe ? "bg-blue-600 text-white rounded-tr-sm" : "bg-white border border-slate-200 text-slate-800 rounded-tl-sm"}`}>
                    {msg.note}
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      <div className="p-3 bg-white border-t border-slate-100 flex items-center gap-2">
        <input 
          type="text" 
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === "Enter" && sendMessage()}
          placeholder="Type a message..."
          className="flex-1 bg-slate-100 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20"
        />
        <button 
          type="button"
          onClick={sendMessage}
          disabled={!input.trim() || sending}
          className="w-10 h-10 bg-blue-600 text-white rounded-xl flex items-center justify-center hover:bg-blue-700 transition-colors disabled:opacity-50"
        >
          <Send className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
