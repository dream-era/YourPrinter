"use client";

import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { createClient } from "@/lib/supabase/client";
import { 
  ArrowLeft, Grid, RefreshCw, ShoppingBag, 
  CheckCircle2, FileText, ChevronRight, 
  Search, Image as ImageIcon, File
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { formatSimpleOrderLabel } from "@/lib/orders/order-number";

type Order = {
  id: string;
  orderNumber: string;
  daily_order_number?: string | null;
  totalPages: number;
  colorMode: string;
  copies: number;
  createdAt: string | Date;
  status: string;
  document?: {
    fileName?: string | null;
    original_filename?: string | null;
  } | null;
  shop?: {
    name?: string | null;
  } | null;
};

function getOrderFileName(order: Order): string {
  return order.document?.original_filename || order.document?.fileName || "";
}

export default function OrdersListClient({
  initialOrders,
  studentId,
}: {
  initialOrders: Order[];
  studentId?: string;
}) {
  const router = useRouter();
  const supabase = createClient();
  const [orders, setOrders] = useState<Order[]>(initialOrders);
  const [activeTab, setActiveTab] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    setOrders(initialOrders);
  }, [initialOrders]);

  useEffect(() => {
    // Subscribe to realtime order updates filtered to this student
    const channel = supabase
      .channel(`student_orders_${studentId || "all"}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "orders",
          filter: studentId ? `student_id=eq.${studentId}` : undefined,
        },
        (payload) => {
          setOrders((prev) => {
            const index = prev.findIndex((o) => o.id === payload.new.id);
            if (index > -1) {
              const updated = [...prev];
              const existing = updated[index];
              const nextStatus = payload.new.status ?? existing.status;
              const nextDailyNum = payload.new.daily_order_number ?? existing.daily_order_number;
              const nextFormatted = formatSimpleOrderLabel({
                id: existing.id,
                daily_order_number: nextDailyNum,
                orderNumber: existing.orderNumber,
                status: nextStatus,
              });
              const shortNum = nextFormatted.label;

              updated[index] = {
                ...existing,
                status: nextStatus,
                daily_order_number: nextDailyNum,
                orderNumber: shortNum,
              };

              // Show toast notification for status change
              const oldStatus = existing.status;
              if (oldStatus !== nextStatus) {
                if (nextStatus === "printing") {
                  toast.success(`${nextFormatted.isSequential ? `Order ${shortNum}` : "Your order"} is now printing!`);
                }
                if (nextStatus === "ready") {
                  toast.success(`${nextFormatted.isSequential ? `Order ${shortNum}` : "Your order"} is ready for pickup!`);
                }
                if (nextStatus === "completed") {
                  toast.success(`${nextFormatted.isSequential ? `Order ${shortNum}` : "Your order"} completed successfully.`);
                }
                if (nextStatus === "cancelled") {
                  toast.error(`Order #${shortNum} was cancelled.`);
                }
              }

              return updated;
            }
            return prev;
          });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "orders",
          filter: studentId ? `student_id=eq.${studentId}` : undefined,
        },
        () => {
          router.refresh();
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          router.refresh();
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [supabase, router, studentId]);

  const tabs = [
    { id: "All", label: "All", icon: Grid },
    { id: "In Progress", label: "In Progress", icon: RefreshCw },
    { id: "Ready", label: "Ready", icon: ShoppingBag },
    { id: "Completed", label: "Completed", icon: CheckCircle2 },
  ];

  const handleRefresh = async () => {
    setIsRefreshing(true);
    router.refresh();
    setTimeout(() => setIsRefreshing(false), 800);
  };

  const getFilteredOrders = () => {
    return orders.filter((order) => {
      // Tab Filter
      if (
        activeTab === "In Progress" &&
        !["pending_payment", "pending", "accepted", "printing", "processing"].includes(order.status)
      ) {
        return false;
      }
      if (activeTab === "Ready" && !["ready", "ready_for_pickup"].includes(order.status)) {
        return false;
      }
      if (activeTab === "Completed" && order.status !== "completed") {
        return false;
      }

      // Search Filter
      if (searchQuery) {
        const query = searchQuery.trim().replace(/^#+/, "").toLowerCase();
        const fileName = getOrderFileName(order);
        return (
          order.orderNumber?.toLowerCase().includes(query) ||
          order.id?.toLowerCase().includes(query) ||
          fileName.toLowerCase().includes(query) ||
          order.shop?.name?.toLowerCase().includes(query)
        );
      }
      return true;
    });
  };

  const filteredOrders = getFilteredOrders();

  const getCardStyle = (status: string) => {
    switch (status) {
      case "pending_payment":
        return {
          iconBg: "bg-amber-50 text-amber-600",
          badgeBg: "bg-amber-50 text-amber-700",
          label: "Payment Pending",
        };
      case "pending":
      case "accepted":
      case "printing":
      case "processing":
        return {
          iconBg: "bg-blue-50 text-[#2563EB]",
          badgeBg: "bg-blue-50 text-[#2563EB]",
          label:
            status === "printing" || status === "processing"
              ? "Printing"
              : status === "accepted"
              ? "Accepted"
              : "In Progress",
        };
      case "failed":
        return {
          iconBg: "bg-red-50 text-red-500",
          badgeBg: "bg-red-50 text-red-600",
          label: "Payment Failed",
        };
      case "ready":
      case "ready_for_pickup":
        return {
          iconBg: "bg-purple-50 text-purple-500",
          badgeBg: "bg-green-50 text-green-700",
          label: "Ready for Pickup",
        };
      case "completed":
        return {
          iconBg: "bg-green-50 text-green-500",
          badgeBg: "bg-green-50 text-green-700",
          label: "Completed",
        };
      case "cancelled":
        return {
          iconBg: "bg-red-50 text-red-500",
          badgeBg: "bg-red-50 text-red-600",
          label: "Cancelled"
        };
      default:
        return {
          iconBg: "bg-gray-50 text-gray-500",
          badgeBg: "bg-gray-50 text-gray-600",
          label: "Unknown"
        };
    }
  };

  const formatOrderDate = (dateString: string | Date) => {
    const date = new Date(dateString);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    
    const timeFormatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const timeString = timeFormatter.format(date);

    if (date.toDateString() === today.toDateString()) {
      return `Today, ${timeString}`;
    } else if (date.toDateString() === yesterday.toDateString()) {
      return `Yesterday, ${timeString}`;
    } else {
      const dateFormatter = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short' });
      return `${dateFormatter.format(date)}, ${timeString}`;
    }
  };

  const getFileIcon = (fileName: string) => {
    if (!fileName) return <FileText className="w-6 h-6" />;
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return <ImageIcon className="w-6 h-6" />;
    if (lower.endsWith(".pdf")) return <FileText className="w-6 h-6" />;
    return <File className="w-6 h-6" />;
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 pb-[100px] font-sans">
      
      {/* Top App Bar */}
      <header className="sticky top-0 z-40 bg-[#F8FAFC]/90 backdrop-blur-xl border-b border-transparent">
        <div className="max-w-[700px] mx-auto px-4 h-16 flex items-center justify-between">
          <button onClick={() => router.replace("/customer/shops")} aria-label="Back to dashboard" className="p-2 -ml-2 rounded-full hover:bg-gray-100 transition-colors text-slate-800">
            <ArrowLeft className="w-6 h-6" />
          </button>
          <h1 className="text-xl font-bold text-slate-900">My Orders</h1>
          <div className="w-10"></div> {/* Spacer for centering */}
        </div>
      </header>

      <main className="max-w-4xl mx-auto pt-2 px-4 flex flex-col gap-5 pb-6">
        
        {/* Search Bar */}
        <div className="relative">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Search className="h-5 w-5 text-slate-400" />
          </div>
          <input
            type="text"
            className="block w-full pl-11 pr-4 py-3.5 bg-white border border-slate-100 rounded-2xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 focus:border-[#2563EB] shadow-[0_2px_10px_rgba(0,0,0,0.02)] transition-all font-medium"
            placeholder="Search orders, shops, or files..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Filter Tabs */}
        <div className="flex overflow-x-auto hide-scrollbar gap-2 pb-2 -mx-4 px-4 snap-x">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`snap-start relative flex items-center gap-2 px-5 py-3 rounded-[20px] font-bold text-sm whitespace-nowrap transition-all duration-300 ${
                  isActive 
                    ? "bg-[#2563EB] text-white shadow-[0_8px_20px_rgba(37,99,235,0.25)]" 
                    : "bg-white text-slate-600 border border-slate-100 hover:bg-slate-50 shadow-[0_2px_10px_rgba(0,0,0,0.02)]"
                }`}
              >
                <Icon className={`w-4 h-4 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Orders List */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 relative">
          
          {/* Pull to refresh visualizer */ }
          {isRefreshing && (
            <div className="absolute -top-10 left-1/2 -translate-x-1/2">
              <RefreshCw className="w-5 h-5 animate-spin text-blue-600" />
            </div>
          )}

          <AnimatePresence mode="popLayout">
            {filteredOrders.length > 0 ? (
              filteredOrders.map((order, i) => {
                const style = getCardStyle(order.status);
                
                return (
                  <motion.div
                    key={order.id}
                    layout
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    transition={{ duration: 0.3, delay: i * 0.05 }}
                  >
                    <Link href={`/customer/order/${order.id}`}>
                      <div className="bg-white rounded-[24px] p-5 shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-slate-100/50 hover:shadow-[0_8px_30px_rgb(0,0,0,0.08)] transition-all group">
                        
                        <div className="flex items-start gap-4">
                          {/* File Icon */}
                          <div className={`w-[52px] h-[52px] rounded-[16px] flex items-center justify-center shrink-0 ${style.iconBg}`}>
                            {getFileIcon(getOrderFileName(order) || "Document")}
                          </div>
                          
                          {/* Details */}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between mb-1">
                              <h3 className="text-lg font-black text-slate-900 tracking-tight truncate pr-2">
                                {formatSimpleOrderLabel(order).label}
                              </h3>
                              <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-[#2563EB] transition-colors shrink-0" />
                            </div>
                            
                            <p className="text-[14px] text-slate-500 font-medium mb-4 truncate">
                              {order.totalPages} pages • {order.colorMode === 'bw' ? 'B&W' : 'Color'} • {order.copies} {order.copies === 1 ? 'Copy' : 'Copies'}
                              {order.shop?.name ? ` • ${order.shop.name}` : ""}
                            </p>
                            
                            <div className="flex items-center justify-between mt-auto">
                              <span className={`px-3 py-1 rounded-full text-[13px] font-bold ${style.badgeBg}`}>
                                {style.label}
                              </span>
                              <span className="text-[13px] font-medium text-slate-400">
                                {order.createdAt ? formatOrderDate(order.createdAt) : "Just now"}
                              </span>
                            </div>
                          </div>
                        </div>

                      </div>
                    </Link>
                  </motion.div>
                );
              })
            ) : (
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="md:col-span-2 flex flex-col items-center justify-center py-20 text-center"
              >
                <div className="w-24 h-24 bg-blue-50 rounded-full flex items-center justify-center mb-6">
                  <FileText className="w-10 h-10 text-[#2563EB]" />
                </div>
                <h3 className="text-xl font-bold text-slate-900 mb-2">No Orders Yet</h3>
                <p className="text-slate-500 mb-8 max-w-[250px]">
                  {searchQuery 
                    ? "No orders match your search criteria." 
                    : "Upload your first document to get started."}
                </p>
                {!searchQuery && (
                  <Link 
                    href="/customer/shops"
                    className="bg-[#2563EB] text-white font-bold py-3.5 px-8 rounded-[16px] hover:bg-blue-700 transition-colors shadow-lg shadow-blue-500/25"
                  >
                    Find a Print Shop
                  </Link>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </main>
    </div>
  );
}
