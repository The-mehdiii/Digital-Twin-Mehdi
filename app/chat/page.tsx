"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useChat } from "@ai-sdk/react";
import { Sidebar } from "@/components/Sidebar";
import { ChatMessages } from "@/components/ChatMessages";
import { ChatInput } from "@/components/ChatInput";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";
import { AlertCircle, X, Menu, Plus } from "lucide-react";

interface Conversation {
  id: string;
  title: string;
  timestamp: string;
}

function formatRelativeTime(date: Date): string {
  const now = new Date();
  const diff = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function ChatPage() {
  const { data: session, status } = useSession();
  const router = useRouter();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(undefined);
  // useChat reads `body` from a ref that only updates after render.
  // A setState in the submit handler is too late, so the first message
  // was sent with conversationId=undefined and the API rejected it.
  const conversationIdRef = useRef<string | undefined>(undefined);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  // RAG sources returned from the API via X-RAG-Sources header
  const [ragSources, setRagSources] = useState<{ filename: string; score: number }[]>([]);

  // Redirect if unauthenticated
  useEffect(() => {
    if (status === "unauthenticated") router.push("/auth/login");
  }, [status, router]);

  // Load past conversations from DB on mount (Fix #2)
  useEffect(() => {
    if (!session) return;
    fetch("/api/conversations")
      .then((r) => r.json())
      .then((data: any[]) => {
        if (!Array.isArray(data)) return;
        setConversations(
          data.map((c) => ({
            id: c.id,
            title: c.title || "Untitled",
            timestamp: formatRelativeTime(new Date(c.updatedAt || c.createdAt)),
          }))
        );
      })
      .catch(console.error);
  }, [session]);

  // AI SDK useChat hook — handles streaming automatically
  const {
    messages,
    input,
    setInput,
    handleSubmit: chatHandleSubmit,
    isLoading,
    error: chatError,
    setMessages,
    reload,
    append,
  } = useChat({
    api: "/api/chat",
    body: { conversationId: activeConversationId, system: SYSTEM_PROMPT },
    onResponse: (response) => {
      // Capture RAG sources from response header (Fix #4 — sources captured here)
      const sourcesHeader = response.headers.get("X-RAG-Sources");
      if (sourcesHeader) {
        try { setRagSources(JSON.parse(sourcesHeader)); } catch {}
      } else {
        setRagSources([]);
      }
    },
    onFinish: () => {
      // No-op: DB persistence is handled server-side in onFinish callback
    },
  });

  const openConversation = useCallback((id: string, title: string) => {
    conversationIdRef.current = id;
    setActiveConversationId(id);
    setConversations((prev) => {
      if (prev.some((c) => c.id === id)) return prev;
      return [{ id, title: title.substring(0, 40) || "New chat", timestamp: "just now" }, ...prev];
    });
  }, []);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim() || isLoading) return;

    const convId = conversationIdRef.current ?? Date.now().toString();
    if (!conversationIdRef.current) {
      openConversation(convId, input);
    }

    chatHandleSubmit(e as React.FormEvent<HTMLFormElement>, {
      body: { conversationId: convId, system: SYSTEM_PROMPT },
    });
  };

  const handleNewChat = useCallback(() => {
    conversationIdRef.current = undefined;
    setMessages([]);
    setInput("");
    setActiveConversationId(undefined);
    setRagSources([]);
  }, [setMessages, setInput]);

  // Delete a conversation: optimistic UI update, then persist to DB
  const handleDeleteConversation = useCallback(async (id: string) => {
    setConversations((prev) => prev.filter((c) => c.id !== id));

    // If the deleted chat was open, reset to a fresh state
    if (conversationIdRef.current === id) {
      conversationIdRef.current = undefined;
      setMessages([]);
      setInput("");
      setActiveConversationId(undefined);
      setRagSources([]);
    }

    try {
      await fetch(`/api/conversations/${id}`, { method: "DELETE" });
    } catch (err) {
      // Conversation may not have been persisted yet; safe to ignore
      console.error("Failed to delete conversation:", err);
    }
  }, [setMessages, setInput]);

  // Handle suggestion button clicks from empty state
  const handleSendSuggestion = useCallback((text: string) => {
    const convId = Date.now().toString();
    openConversation(convId, text);
    append(
      { role: "user", content: text },
      { body: { conversationId: convId, system: SYSTEM_PROMPT } }
    );
  }, [append, openConversation]);

  // Load messages when switching to an existing conversation
  const handleSelectConversation = useCallback(async (id: string) => {
    conversationIdRef.current = id;
    setActiveConversationId(id);
    setRagSources([]);
    try {
      const res = await fetch(`/api/conversations/${id}`);
      if (!res.ok) return;
      const data = await res.json();
      const msgs = (data.messages || []).map((m: any) => ({
        id: m.id,
        role: m.role,
        content: m.content,
      }));
      setMessages(msgs);
    } catch (err) {
      console.error("Failed to load conversation:", err);
    }
  }, [setMessages]);

  return (
    <div style={{ display: "flex", width: "100%", height: "100vh", overflow: "hidden" }}>
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConversationId}
        onNewChat={() => { handleNewChat(); setIsMobileSidebarOpen(false); }}
        onSelectConversation={(id) => { handleSelectConversation(id); setIsMobileSidebarOpen(false); }}
        onDeleteConversation={handleDeleteConversation}
        isMobileOpen={isMobileSidebarOpen}
        onMobileClose={() => setIsMobileSidebarOpen(false)}
      />
      <main style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, height: "100vh", overflow: "hidden", background: "linear-gradient(180deg, #0a0d10 0%, #0d1117 100%)" }}>
        <header style={{ padding: "14px 20px", borderBottom: "1px solid rgba(255,255,255,0.06)", flexShrink: 0, background: "rgba(10,13,16,0.8)", backdropFilter: "blur(20px)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {/* Hamburger for mobile */}
            <button
              onClick={() => setIsMobileSidebarOpen(true)}
              style={{ display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", border: "none", color: "#67e8f9", cursor: "pointer", padding: "6px", borderRadius: "8px", marginRight: "2px" }}
              className="md:hidden"
            >
              <Menu size={22} />
            </button>
            <div style={{ width: "36px", height: "36px", borderRadius: "10px", background: "linear-gradient(135deg, #06b6d4, #22d3ee)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <span style={{ fontSize: "16px" }}>✨</span>
            </div>
            <div>
              <h1 style={{ fontSize: "18px", fontWeight: 700, color: "#ecfeff", margin: 0, letterSpacing: "-0.01em" }}>Mehdi's Digital Twin</h1>
              <p style={{ fontSize: 13, color: "rgba(165,243,252,0.5)", margin: "2px 0 0 0" }}>AI-powered assistant · Always online</p>
            </div>

            {/* Quick New Chat — always available */}
            <button
              onClick={handleNewChat}
              title="New chat"
              aria-label="Start a new chat"
              style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8, background: "rgba(6,182,212,0.1)", border: "1px solid rgba(6,182,212,0.25)", color: "#67e8f9", cursor: "pointer", padding: "8px 14px", borderRadius: 10, fontSize: 13, fontWeight: 600 }}
            >
              <Plus size={16} strokeWidth={2.5} />
              <span className="hidden sm:inline">New Chat</span>
            </button>
          </div>
        </header>

        {/* Error banner */}
        {chatError && (
          <div style={{ position: "fixed", top: 20, right: 20, zIndex: 1000, background: "linear-gradient(135deg,#450a0a,#7f1d1d)", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 12, padding: "16px 20px", maxWidth: 400 }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <AlertCircle size={20} style={{ color: "#f87171", flexShrink: 0, marginTop: 2 }} />
              <div style={{ flex: 1 }}>
                <p style={{ color: "#fecaca", fontSize: 14, margin: 0 }}>{chatError.message || "An error occurred."}</p>
                <button onClick={() => reload()} style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 10, padding: "6px 12px", background: "rgba(239,68,68,0.2)", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 6, color: "#fecaca", fontSize: 13 }}>
                  Retry
                </button>
              </div>
            </div>
          </div>
        )}

        {/* RAG Sources banner (Fix #4) */}
        {ragSources.length > 0 && (
          <div style={{ padding: "8px 24px", background: "rgba(6,182,212,0.07)", borderBottom: "1px solid rgba(6,182,212,0.15)", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, color: "#67e8f9", fontWeight: 600 }}>📎 Sources used:</span>
            {ragSources.map((s, i) => (
              <span key={i} style={{ fontSize: 12, background: "rgba(6,182,212,0.12)", border: "1px solid rgba(6,182,212,0.25)", borderRadius: 6, padding: "2px 10px", color: "#a5f3fc" }}>
                {s.filename} <span style={{ opacity: 0.6 }}>{s.score}%</span>
              </span>
            ))}
            <button onClick={() => setRagSources([])} style={{ marginLeft: "auto", background: "transparent", border: "none", color: "#67e8f9", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>
              <X size={14} />
            </button>
          </div>
        )}

        <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column" }}>
          <ChatMessages messages={messages as any} isLoading={isLoading} onSendSuggestion={handleSendSuggestion} />
        </div>

        <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", flexShrink: 0, background: "rgba(10,13,16,0.7)", backdropFilter: "blur(24px)", padding: "12px 0 max(12px, env(safe-area-inset-bottom))" }}>
          <ChatInput input={input} setInput={setInput} handleSubmit={handleSubmit} isLoading={isLoading} />
        </div>
      </main>
    </div>
  );
}
