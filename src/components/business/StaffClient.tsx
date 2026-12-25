"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Search,
  Plus,
  User,
  Phone,
  Shield,
  X,
  AlertCircle,
  KeyRound,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
  RequestTimeoutError,
} from "@/lib/net/fetch-with-timeout";

type StaffRole = "manager" | "printer_operator" | "cashier";

interface StaffMember {
  id: string;
  display_name: string;
  phone: string;
  role: StaffRole;
  active: boolean;
  last_login_at: string | null;
  created_at: string;
}

const ROLE_LABELS: Record<StaffRole, string> = {
  manager: "Manager",
  printer_operator: "Printer Operator",
  cashier: "Cashier",
};

export default function StaffClient({
  shopId,
  isOwner = true,
}: {
  shopId: string;
  isOwner?: boolean;
}) {
  const [employees, setEmployees] = useState<StaffMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEmp, setSelectedEmp] = useState<StaffMember | null>(null);

  // Edit state for selected employee
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editRole, setEditRole] = useState<StaffRole>("printer_operator");
  const [editActive, setEditActive] = useState(true);
  const [editNewPin, setEditNewPin] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Add modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newRole, setNewRole] = useState<StaffRole>("printer_operator");
  const [newPin, setNewPin] = useState("");
  const [creating, setCreating] = useState(false);

  const mountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const errorRef = useRef<string | null>(error);
  errorRef.current = error;
  const employeesCountRef = useRef(0);
  employeesCountRef.current = employees.length;

  const fetchStaff = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    if (!isOwner) {
      setLoading(false);
      return;
    }
    if (silent && inFlightRef.current) return;
    if (!silent && abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;

    if (!silent && mountedRef.current) {
      setLoading(true);
      setError(null);
    }

    try {
      const res = await fetchWithTimeout(`/api/shops/${shopId}/staff`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Staff list took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return;

      if (!res.ok) {
        throw new Error(data.error || `Failed to load staff (${res.status})`);
      }
      lastFetchAtRef.current = Date.now();
      setEmployees(data.staff || []);
      setError(null);
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      const msg = getNetworkErrorMessage(err, "Failed to load staff members");
      if (!silent || employeesCountRef.current === 0) {
        setError(msg);
      } else {
        toast.error(msg);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [shopId, isOwner]);

  useEffect(() => {
    mountedRef.current = true;
    fetchStaff();

    const handleResumeRecovery = () => {
      if (!mountedRef.current || !isOwner || inFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!errorRef.current && Date.now() - lastFetchAtRef.current < 15_000) return;
      fetchStaff({ silent: !errorRef.current && employeesCountRef.current > 0 });
    };

    document.addEventListener("visibilitychange", handleResumeRecovery);
    window.addEventListener("pageshow", handleResumeRecovery);

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRef.current = false;
      document.removeEventListener("visibilitychange", handleResumeRecovery);
      window.removeEventListener("pageshow", handleResumeRecovery);
    };
  }, [fetchStaff, isOwner]);

  const openEditor = (emp: StaffMember) => {
    setSelectedEmp(emp);
    setEditDisplayName(emp.display_name || "");
    setEditRole(emp.role);
    setEditActive(emp.active);
    setEditNewPin("");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmp || savingEdit) return;
    if (editNewPin && !/^\d{4,6}$/.test(editNewPin)) {
      toast.error("New PIN must be 4-6 digits");
      return;
    }

    setSavingEdit(true);
    try {
      const payload: Record<string, unknown> = {
        displayName: editDisplayName.trim(),
        role: editRole,
        active: editActive,
      };
      if (editNewPin.trim()) {
        payload.newPin = editNewPin.trim();
      }

      const res = await fetchWithTimeout(`/api/shops/${shopId}/staff/${selectedEmp.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        timeoutMs: 10_000,
        timeoutMessage: "Staff update timed out. Refreshing authoritative staff list...",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current) return;
      if (!res.ok) {
        throw new Error(data.error || "Failed to update staff member");
      }

      toast.success("Staff member updated");
      setSelectedEmp(null);
      await fetchStaff({ silent: true });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      toast.error(getNetworkErrorMessage(err, "Update failed"));
      if (err instanceof RequestTimeoutError) {
        await fetchStaff({ silent: true });
      }
    } finally {
      if (mountedRef.current) {
        setSavingEdit(false);
      }
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    if (!newName.trim() || !newPhone.trim() || !/^\d{4,6}$/.test(newPin.trim())) {
      toast.error("Name, phone, and a 4-6 digit PIN are required");
      return;
    }

    setCreating(true);
    try {
      const res = await fetchWithTimeout(`/api/shops/${shopId}/staff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: newName.trim(),
          phone: newPhone.trim(),
          role: newRole,
          pin: newPin.trim(),
        }),
        timeoutMs: 10_000,
        timeoutMessage: "Invite timed out. Refreshing staff list...",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current) return;
      if (!res.ok) {
        throw new Error(data.error || "Failed to invite staff member");
      }

      toast.success("Employee added! They can now sign in with their phone and PIN.");
      setShowAddModal(false);
      setNewName("");
      setNewPhone("");
      setNewRole("printer_operator");
      setNewPin("");
      await fetchStaff({ silent: true });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      toast.error(getNetworkErrorMessage(err, "Failed to add employee"));
      if (err instanceof RequestTimeoutError) {
        await fetchStaff({ silent: true });
      }
    } finally {
      if (mountedRef.current) {
        setCreating(false);
      }
    }
  };

  const filteredStaff = employees.filter((e) => {
    const q = searchQuery.toLowerCase();
    return (
      (e.display_name || "").toLowerCase().includes(q) ||
      (e.phone || "").toLowerCase().includes(q) ||
      (e.role || "").toLowerCase().includes(q)
    );
  });

  if (!isOwner) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-[#F9FAFB]">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-md text-center shadow-sm">
          <Shield className="w-10 h-10 text-amber-500 mx-auto mb-3" />
          <h2 className="text-lg font-bold text-slate-900 mb-2">Owner Access Required</h2>
          <p className="text-sm text-slate-500">
            Only the shop owner can view, invite, or manage staff members and PINs.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full lg:h-full w-full relative">
      {/* LEFT CONTENT AREA */}
      <div className="flex-1 flex flex-col min-h-0 lg:h-full lg:overflow-hidden relative">
        {/* Header Row */}
        <header className="flex items-center justify-between px-4 sm:px-8 py-6 shrink-0 bg-[#F9FAFB]">
          <div>
            <h1 className="text-[26px] font-bold text-slate-900 tracking-tight">Employees</h1>
            <p className="text-sm text-slate-500 font-medium mt-0.5">
              Manage counter operators, cashiers, and PIN access
            </p>
          </div>

          <button
            type="button"
            onClick={() => fetchStaff()}
            disabled={loading}
            className="p-2.5 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-slate-700 transition-colors shadow-sm"
            title="Refresh staff list"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </header>

        {/* Filter & Search Row */}
        <div className="px-4 sm:px-8 pb-6 shrink-0 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
          <div className="relative w-full md:w-[320px]">
            <Search className="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search employees..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-[#FF6B57] focus:ring-1 focus:ring-[#FF6B57]/20 text-[14px] text-slate-700 placeholder-slate-400 shadow-sm"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="w-full md:w-auto min-h-[44px] justify-center bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white px-5 py-2.5 rounded-xl font-semibold flex items-center gap-2 text-[14px] shadow-xs transition-all active:scale-95"
          >
            <Plus className="w-5 h-5" />
            Add Employee
          </button>
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-8 pb-8 hide-scrollbar">
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse">
              {[1, 2, 3].map((card) => (
                <div key={card} className="bg-white rounded-2xl p-5 border border-slate-200 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-2xl bg-slate-200" />
                      <div className="space-y-2">
                        <div className="h-4 w-28 bg-slate-200 rounded" />
                        <div className="h-3 w-20 bg-slate-100 rounded" />
                      </div>
                    </div>
                    <div className="h-5 w-14 bg-slate-100 rounded-full" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center max-w-md mx-auto mt-10">
              <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
              <p className="text-sm font-semibold text-red-700 mb-4">{error}</p>
              <button
                type="button"
                onClick={() => fetchStaff()}
                className="px-4 py-2 bg-red-600 text-white rounded-xl text-sm font-bold hover:bg-red-700"
              >
                Retry
              </button>
            </div>
          ) : filteredStaff.length === 0 ? (
            <div className="text-center max-w-sm mx-auto py-16">
              <div className="w-20 h-20 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-6">
                <User className="w-10 h-10 text-slate-400" />
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">
                {employees.length === 0 ? "No staff members yet" : "No matching employees"}
              </h3>
              <p className="text-slate-500 font-medium leading-relaxed">
                {employees.length === 0
                  ? "Add your first employee with a 4–6 digit PIN to let them manage orders at your counter."
                  : "Try clearing your search filter."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredStaff.map((emp) => {
                const initials = (emp.display_name || "ST").substring(0, 2).toUpperCase();
                return (
                  <button
                    key={emp.id}
                    onClick={() => openEditor(emp)}
                    className={`text-left bg-white rounded-2xl p-5 border transition-all shadow-sm hover:shadow-md ${
                      selectedEmp?.id === emp.id
                        ? "border-[#FF6B57] ring-2 ring-[#FF6B57]/15"
                        : "border-slate-200 hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 mb-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-[#FFF2F0] text-[#FF6B57] font-black flex items-center justify-center text-sm shrink-0">
                          {initials}
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-bold text-slate-900 truncate">{emp.display_name}</h3>
                          <p className="text-xs font-semibold text-slate-500">
                            {ROLE_LABELS[emp.role] || emp.role}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${
                          emp.active
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {emp.active ? "Active" : "Disabled"}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 text-xs text-slate-600 font-medium">
                      <Phone className="w-3.5 h-3.5 text-slate-400" />
                      <span>{emp.phone}</span>
                    </div>
                    {emp.last_login_at && (
                      <p className="text-[11px] text-slate-400 mt-2">
                        Last login: {new Date(emp.last_login_at).toLocaleDateString()}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT CONTENT AREA: EMPLOYEE DETAILS */}
      <AnimatePresence>
        {selectedEmp && (
          <motion.div
            initial={{ x: 400, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 400, opacity: 0 }}
            transition={{ type: "spring", damping: 30, stiffness: 300 }}
            className="w-full sm:w-[400px] absolute right-0 top-0 sm:relative bg-white h-full border-l border-slate-100 shadow-[-10px_0_30px_rgba(0,0,0,0.04)] flex flex-col z-40 shrink-0"
          >
            <div className="px-6 py-5 flex justify-between items-center border-b border-slate-100">
              <h2 className="text-lg font-bold text-slate-900">Manage Employee</h2>
              <button
                onClick={() => setSelectedEmp(null)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="flex-1 overflow-y-auto p-6 space-y-5">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-medium focus:outline-none focus:border-[#FF6B57]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={selectedEmp.phone}
                  disabled
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 text-sm font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Role
                </label>
                <select
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as StaffRole)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-medium bg-white focus:outline-none focus:border-[#FF6B57]"
                >
                  <option value="printer_operator">Printer Operator</option>
                  <option value="cashier">Cashier</option>
                  <option value="manager">Manager</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Reset PIN (Optional, 4-6 digits)
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="Leave blank to keep existing PIN"
                    value={editNewPin}
                    onChange={(e) => setEditNewPin(e.target.value.replace(/\D/g, ""))}
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-medium focus:outline-none focus:border-[#FF6B57]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between p-4 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <p className="font-bold text-sm text-slate-900">Active Access</p>
                  <p className="text-xs text-slate-500">
                    Disabling revokes active PIN sessions immediately.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditActive(!editActive)}
                  className={`w-12 h-6 rounded-full p-1 transition-colors ${
                    editActive ? "bg-emerald-500" : "bg-slate-300"
                  }`}
                >
                  <div
                    className={`w-4 h-4 rounded-full bg-white transition-transform ${
                      editActive ? "translate-x-6" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setSelectedEmp(null)}
                  className="flex-1 min-h-[44px] py-3 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="flex-1 min-h-[44px] py-3 rounded-xl bg-[#2A5BE9] text-white font-bold text-sm hover:bg-[#1f4cd9] disabled:opacity-60"
                >
                  {savingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ADD EMPLOYEE MODAL */}
      <AnimatePresence>
        {showAddModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100"
            >
              <div className="flex items-center justify-between mb-5">
                <h2 className="text-xl font-bold text-slate-900">Add Employee</h2>
                <button
                  onClick={() => setShowAddModal(false)}
                  className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleCreateStaff} className="space-y-4">
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Rahul Sharma"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#FF6B57]"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">Phone Number</label>
                  <input
                    type="tel"
                    required
                    placeholder="e.g. 9876543210"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#FF6B57]"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">Role</label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as StaffRole)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm bg-white focus:outline-none focus:border-[#FF6B57]"
                  >
                    <option value="printer_operator">Printer Operator</option>
                    <option value="cashier">Cashier</option>
                    <option value="manager">Manager</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">
                    4–6 Digit Login PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    minLength={4}
                    maxLength={6}
                    placeholder="e.g. 1234"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#FF6B57]"
                  />
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="flex-1 py-3 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm hover:bg-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className="flex-1 py-3 rounded-xl bg-[#FF6B57] text-white font-bold text-sm hover:bg-[#F25C47] disabled:opacity-60"
                  >
                    {creating ? "Adding..." : "Add Employee"}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
