"use client";

import React, { useEffect, useState } from "react";
import Image, { getImageProps } from "next/image";
import Link from "next/link";
import { ArrowRight, Play, Cloud, Sliders, Map, ShoppingBag, Menu, X } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";

export default function HeroSection() {
  const [scrolled, setScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const common = { alt: "Premium SaaS Background", fill: true, priority: true, sizes: "100vw" };
  const { props: mobileProps } = getImageProps({ ...common, src: "/image777.webp", quality: 80 });
  const { props: desktopProps } = getImageProps({ ...common, src: "/image.webp", quality: 90 });

  useEffect(() => {
    const handleScroll = () => {
      const next = window.scrollY > 20;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mobileMenuOpen]);

  return (
    <section className="relative w-full min-h-screen flex flex-col justify-between overflow-hidden bg-[#0A122D]">
      
      {/* Cinematic Background */}
      <div className="absolute inset-0 z-0 scale-[1.02] origin-center pointer-events-none">
        <picture>
          <source media="(max-width: 767px)" srcSet={mobileProps.srcSet} />
          <source media="(min-width: 768px)" srcSet={desktopProps.srcSet} />
          <img
            {...desktopProps}
            alt="Premium SaaS Background"
            className="object-cover object-center brightness-[1.10] contrast-[1.08] absolute inset-0 w-full h-full"
          />
        </picture>
        
        {/* 1. Subtle Blue Gradient Overlay (10-18%) */}
        <div 
          className="absolute inset-0"
          style={{
            background: "linear-gradient(180deg, rgba(15,91,255,0.18) 0%, rgba(15,91,255,0.10) 100%)"
          }}
        />
        
        {/* 2. Soft Radial Glow behind heading */}
        <div 
          className="absolute inset-0"
          style={{
            background: "radial-gradient(circle at 20% 40%, rgba(255,255,255,0.12) 0%, transparent 50%)"
          }}
        />
        
        {/* 3. Gentle vignette on outer edges only */}
        <div 
          className="absolute inset-0"
          style={{
            boxShadow: "inset 0 0 180px rgba(0,0,0,0.3)"
          }}
        />

        {/* Lighting: Warm orange bloom around clouds & lamp */}
        <div className="hidden md:block absolute bottom-[10%] right-[15%] w-[700px] h-[600px] bg-orange-500/20 rounded-full blur-[140px]" />
        
        {/* Lighting: Soft blue glow in upper sky */}
        <div className="hidden md:block absolute top-0 left-[20%] w-[600px] h-[400px] bg-blue-400/20 rounded-full blur-[120px]" />

        {/* Atmosphere: Hidden entirely on mobile for performance, removed continuous animations */}
        <div className="absolute inset-0 overflow-hidden opacity-80 hidden md:block">
          <div className="absolute top-[12%] left-[15%] w-1 h-1 bg-white rounded-full blur-[1px] opacity-70" />
          <div className="absolute top-[28%] left-[45%] w-[2px] h-[2px] bg-blue-100 rounded-full blur-[1px] opacity-50" />
          <div className="absolute top-[20%] left-[80%] w-1.5 h-1.5 bg-[#DFFF3E] rounded-full blur-[2px] opacity-80" />
          <div className="absolute top-[50%] left-[10%] w-[3px] h-[3px] bg-white rounded-full blur-[2px] opacity-40" />
          
          {/* Subtle static cloud */}
          <div className="absolute top-[-10%] right-[-10%] w-[1000px] h-[800px] bg-white/5 rounded-full blur-[140px] pointer-events-none opacity-20" />
        </div>
      </div>

      {/* Navigation (Premium Glassmorphism) */}
      <header
        className="fixed top-0 left-0 right-0 z-50 transition-all duration-300 ease-out"
        style={{
          background: scrolled ? "rgba(10,18,45,0.45)" : "transparent",
          backdropFilter: scrolled ? "blur(20px)" : "none",
          borderBottom: scrolled ? "1px solid rgba(255,255,255,0.08)" : "1px solid transparent",
          padding: scrolled ? "12px 0" : "16px 0",
        }}
      >
        <div className="max-w-[1400px] mx-auto px-5 md:px-12 flex items-center justify-between h-[50px] sm:h-[60px]">
          <Link href="/" className="flex items-center gap-2 group shrink-0 min-w-0">
            <div className="relative w-[28px] h-[28px] sm:w-[36px] sm:h-[36px] rounded-xl overflow-hidden shadow-lg group-hover:scale-105 transition-transform duration-300 shrink-0">
              <Image src="/logo.webp" alt="YourPrinter Logo" fill className="object-contain bg-white" />
            </div>
            <span className="text-white font-extrabold text-[16px] sm:text-2xl tracking-tight leading-none truncate">YourPrinter</span>
          </Link>
          
          <nav className="hidden md:flex items-center gap-10 text-white font-medium text-[15px]">
            <Link href="/" className="border-b-2 border-[#DFFF3E] pb-1 font-bold">Home</Link>
            <Link href="/services" className="hover:text-white/80 transition-colors">Services</Link>
            <Link href="/how-it-works" className="hover:text-white/80 transition-colors">How It Works</Link>
            <Link href="/pricing" className="hover:text-white/80 transition-colors">Pricing</Link>
            <Link href="/about" className="hover:text-white/80 transition-colors">About Us</Link>
          </nav>
          
          <div className="flex items-center shrink-0 ml-2 gap-2 sm:gap-3">
            <Link 
              href="/auth/signup?type=student" 
              className="bg-[#DFFF3E] text-[#0A122D] font-bold px-3 py-2 sm:px-6 sm:py-3 rounded-[12px] sm:rounded-[16px] hover:scale-105 transition-all duration-300 flex items-center justify-center gap-1.5 w-[110px] sm:w-[150px] text-[13px] sm:text-[15px] whitespace-nowrap"
              style={{ boxShadow: "0 4px 20px rgba(223,255,62,0.2)" }}
            >
              Get Started
              <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            </Link>
            
            {/* Mobile Hamburger Menu */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-landing-menu"
              aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
              className="md:hidden flex items-center justify-center w-[40px] h-[40px] rounded-full bg-white text-[#0A122D] shrink-0 hover:scale-105 active:scale-95 transition-transform shadow-md"
            >
              {mobileMenuOpen ? (
                <X className="w-5 h-5 sm:w-6 sm:h-6" />
              ) : (
                <Menu className="w-5 h-5 sm:w-6 sm:h-6" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            id="mobile-landing-menu"
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 z-[60] bg-[#0A122D]/70 backdrop-blur-sm md:hidden flex justify-end"
          >
            <motion.nav
              aria-label="Mobile menu links"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 28, stiffness: 300 }}
              onClick={(e) => e.stopPropagation()}
              className="w-[82%] max-w-[320px] h-full bg-[#0A122D]/95 border-l border-white/15 text-white flex flex-col justify-between p-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl"
            >
              <div>
                <div className="flex items-center justify-between pb-5 border-b border-white/10">
                  <Link
                    href="/"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center gap-2.5"
                  >
                    <div className="relative w-8 h-8 rounded-xl overflow-hidden bg-white shrink-0">
                      <Image src="/logo.webp" alt="YourPrinter Logo" fill className="object-contain" />
                    </div>
                    <span className="font-extrabold text-lg tracking-tight">YourPrinter</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    aria-label="Close navigation menu"
                    className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="mt-6 flex flex-col gap-1.5">
                  {[
                    { label: "Home", href: "/" },
                    { label: "Services", href: "/services" },
                    { label: "How It Works", href: "/how-it-works" },
                    { label: "Pricing", href: "/pricing" },
                    { label: "About Us", href: "/about" },
                  ].map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className="min-h-[46px] px-4 rounded-xl flex items-center text-base font-semibold text-white/90 hover:text-white hover:bg-white/10 transition-colors"
                    >
                      {item.label}
                    </Link>
                  ))}
                </div>
              </div>

              <div className="pt-6 border-t border-white/10 flex flex-col gap-3">
                <Link
                  href="/auth/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="min-h-[48px] w-full rounded-2xl border border-white/20 bg-white/10 hover:bg-white/15 text-white font-bold text-sm flex items-center justify-center transition-colors"
                >
                  Login
                </Link>
                <Link
                  href="/auth/signup?type=student"
                  onClick={() => setMobileMenuOpen(false)}
                  className="min-h-[48px] w-full rounded-2xl bg-[#DFFF3E] text-[#0A122D] font-bold text-sm flex items-center justify-center gap-2 shadow-lg transition-transform active:scale-95"
                >
                  <span>Get Started</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </div>
            </motion.nav>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content (Vertically Centered & Left Aligned) */}
      <div className="relative z-10 flex-1 flex flex-col justify-center max-w-[1400px] mx-auto w-full px-5 md:px-12 pt-[100px] sm:pt-[120px] pb-24 sm:pb-16 min-h-[100svh] md:min-h-[60vh]">
        <div className="max-w-[800px] flex flex-col w-full">
          {/* Headline */}
          <h1
            className="font-[900] text-white tracking-[-1px] md:tracking-[-2px] leading-[0.95]"
            style={{ fontSize: "clamp(48px, 15vw, 88px)", wordBreak: "break-word", paddingTop: "max(16px, env(safe-area-inset-top))" }}
          >
            Print <br className="md:hidden" />
            made <br className="md:hidden" />
            simple, <br />
            <span className="text-[#DFFF3E] relative inline-block mt-1 sm:mt-0">
              <span className="relative z-10">anywhere.</span>
              <span className="hidden md:block absolute inset-0 bg-[#DFFF3E] blur-[30px] opacity-25 z-0 pointer-events-none"></span>
            </span>
          </h1>
          
          {/* Subtitle */}
          <p
            className="text-[18px] sm:text-[20px] md:text-[24px] max-w-[340px] sm:max-w-[650px] font-medium leading-[1.45] sm:leading-[1.7] mt-5 sm:mt-8"
            style={{ color: "rgba(255,255,255,0.92)" }}
          >
            Upload, customize and print your documents with trusted print shops near you. Experience the future of seamless printing.
          </p>
          
          {/* Buttons */}
          <div className="flex flex-col sm:flex-row items-center gap-3 sm:gap-6 w-full mt-8 sm:mt-12">
            {/* Primary Button */}
            <Link 
              href="/auth/login?type=student"
              className="group relative w-full sm:w-auto md:max-w-[500px] bg-[#DFFF3E] text-[#0A122D] font-bold px-6 h-[56px] sm:h-[72px] rounded-[16px] sm:rounded-[18px] flex items-center justify-center gap-3 text-[17px] sm:text-[18px] transition-all duration-300 hover:-translate-y-1 hover:scale-[1.03]"
              style={{ 
                boxShadow: "0 8px 25px rgba(223,255,62,0.15)",
              }}
            >
              <Cloud className="w-5 h-5 shrink-0" />
              Upload & Print
            </Link>

            {/* Secondary Button */}
            <Link 
              href="/how-it-works"
              className="group relative w-full sm:w-auto md:max-w-[500px] flex items-center justify-center gap-3 text-[17px] sm:text-[18px] font-bold text-white px-6 h-[56px] sm:h-[72px] rounded-[16px] sm:rounded-[18px] transition-all duration-300 overflow-hidden hover:bg-[rgba(10,18,45,0.8)]"
              style={{ 
                background: "rgba(10,18,45,0.6)",
                backdropFilter: "blur(20px)",
                border: "1px solid rgba(255,255,255,0.2)",
              }}
            >
              How It Works
              <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center bg-white shrink-0">
                <Play className="w-3 h-3 sm:w-4 sm:h-4 ml-0.5 text-[#0A122D]" fill="currentColor" />
              </div>
            </Link>
          </div>
        </div>
      </div>

      {/* Glass Feature Cards (Resting at Bottom) */}
      <div className="relative z-20 w-full px-6 sm:px-12 pb-10 mt-auto">
        <div className="max-w-[1400px] mx-auto flex overflow-x-auto md:grid md:grid-cols-4 gap-6 pb-4 no-scrollbar">
          {/* Cards Data */}
          {[
            { title: "Upload Document", desc: "Upload your file in seconds.", icon: Cloud },
            { title: "Customize", desc: "Choose options that suit your needs.", icon: Sliders },
            { title: "Choose Location", desc: "Find nearby print shops.", icon: Map },
            { title: "We Print", desc: "High quality prints, always.", icon: ShoppingBag }
          ].map((card, i) => (
            <div key={i} className="min-w-[260px] md:min-w-0">
              <div className="w-full h-full">
                <div 
                  className="group relative w-full h-[140px] md:h-[160px] rounded-[22px] p-5 overflow-hidden transition-all duration-300 cursor-pointer flex flex-col justify-center hover:-translate-y-1 hover:scale-[1.02] hover:bg-[rgba(255,255,255,0.14)]"
                  style={{
                    background: "rgba(255,255,255,0.10)",
                    backdropFilter: "blur(20px)",
                    border: "1px solid rgba(255,255,255,0.18)",
                    boxShadow: "0 20px 50px rgba(0,0,0,0.15)",
                  }}
                >
                  {/* Glass Reflection */}
                  <div className="hidden md:block absolute inset-0 -translate-x-[150%] skew-x-[-30deg] bg-gradient-to-r from-transparent via-white/5 to-transparent group-hover:animate-glass-shine" />
                  
                  {/* Card Content */}
                  <div className="relative z-10 flex flex-col gap-3">
                    <div className="flex items-center gap-3">
                      <card.icon className="w-6 h-6 text-[#DFFF3E]" strokeWidth={2.5} />
                      <h3 className="text-white font-bold text-[17px] leading-tight">{card.title}</h3>
                    </div>
                    <p className="text-white/80 text-[14px] leading-snug">{card.desc}</p>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

    </section>
  );
}
