import { Toaster as SonnerToaster } from "@/components/ui/sonner"
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { HelmetProvider } from 'react-helmet-async';
import { BrowserRouter as Router, Route, Routes, Navigate, useLocation } from 'react-router-dom';
import { useEffect, lazy, Suspense } from 'react';
import Navbar from '@/components/Navbar';
import { motion, AnimatePresence } from 'framer-motion';

const SITE = "Ma Belle Promo";

const PAGE_TITLES = {
  "/":                           "Accueil",
  "/association/qui-sommes-nous": "Qui sommes-nous",
  "/association/credo":          "Notre Credo",
  "/association/ambition":       "Notre Ambition",
  "/association/equipe":         "Notre Équipe",
  "/association/sponsors":       "Nos Partenaires",
  "/activites/evenements":       "Événements",
  "/activites/webinaires":       "Webinaires & Rencontres",
  "/activites/projets":          "Nos Réalisations",
  "/activites/programmes":       "Nos Programmes",
  "/activites/plan-action-2026": "Plan d'Action 2026",
  "/implications/adhesion":      "Adhésion",
  "/implications/benevolat":     "Bénévolat",
  "/implications/charte-benevole": "Charte de bénévolat",
  "/implications/cotisation":    "Cotisation",
  "/implications/soutenir":      "Nous Soutenir",
  "/informations/actualites":    "Actualités",
  "/informations/mediatheque":   "Médiathèque",
  "/informations/documents":     "Documents",
  "/informations/contacts":      "Contacts",
  "/informations/communiques":   "Communiqués",
  "/boutique":                   "Boutique MBP",
  "/don":                        "Faire un Don",
  "/don/merci":                  "Merci !",
  "/paiement/retour":            "Retour de paiement",
  "/espace-membre":              "Mon Espace",
  "/annuaire":                   "Annuaire des Membres",
  "/ressources":                 "Ressources Juridiques",
  "/login":                      "Connexion",
  "/dashboard":                  "Tableau de Bord",
  "/verifier":                   "Vérification d'attestation",
  "/galeries":                   "Galeries photos",
  "/sondage":                    "Sondage MBP",
};

function PageTitleUpdater() {
  const { pathname } = useLocation();
  useEffect(() => {
    const label =
      PAGE_TITLES[pathname] ??
      (pathname.startsWith("/actualites/") ? "Article" : null);
    document.title = label ? `${label} — ${SITE}` : SITE;
  }, [pathname]);
  return null;
}
import { CartProvider } from '@/contexts/CartContext';
import CartSidebar from '@/components/shop/CartSidebar';
import CheckoutModal from '@/components/shop/CheckoutModal';
import MaintenanceGate, { MAINTENANCE_MODE } from '@/components/MaintenanceGate';
import CookieBanner from '@/components/CookieBanner';
import SplashScreen from '@/components/SplashScreen';
import PageNotFound from './lib/PageNotFound';
import { LocalAuthProvider, useLocalAuth } from '@/lib/LocalAuth';
import ScrollToTop from '@/components/ScrollToTop';
import SmoothScroll from '@/components/SmoothScroll';
import ErrorBoundary from '@/components/ErrorBoundary';

// Pages chargées immédiatement (chemin critique)
import Home from './pages/Home';
import Layout from './components/Layout';
import Login from './pages/Login';
import ResetPassword from './pages/ResetPassword';
import Actualites from './pages/Actualites';
import Contacts from './pages/Contacts';

// Pages chargées à la demande (code splitting)
const QuiSommesNous  = lazy(() => import('./pages/QuiSommesNous'));
const Credo          = lazy(() => import('./pages/Credo'));
const Ambition       = lazy(() => import('./pages/Ambition'));
const Equipe         = lazy(() => import('./pages/Equipe'));
const Sponsors       = lazy(() => import('./pages/Sponsors'));
const Evenements     = lazy(() => import('./pages/Evenements'));
const Projets        = lazy(() => import('./pages/Projets'));
const ProjetDetail   = lazy(() => import('./pages/ProjetDetail'));
const Programmes     = lazy(() => import('./pages/Programmes'));
const Adhesion       = lazy(() => import('./pages/Adhesion'));
const Benevolat      = lazy(() => import('./pages/Benevolat'));
const CharteBenevolat = lazy(() => import('./pages/CharteBenevolat'));
const Cotisation     = lazy(() => import('./pages/Cotisation'));
const NousSoutenir   = lazy(() => import('./pages/NousSoutenir'));
const Mediatheque    = lazy(() => import('./pages/Mediatheque'));
const Documents      = lazy(() => import('./pages/Documents'));
const Communiques    = lazy(() => import('./pages/Communiques'));
const ArticleDetail  = lazy(() => import('./pages/ArticleDetail'));
const Don            = lazy(() => import('./pages/Don'));
const MerciDon       = lazy(() => import('./pages/MerciDon'));
const EspaceMembre   = lazy(() => import('./pages/EspaceMembre'));
const AnnuaireMembres = lazy(() => import('./pages/AnnuaireMembres'));
const Ressources     = lazy(() => import('./pages/Ressources'));
const Opportunites   = lazy(() => import('./pages/Opportunites'));
const Dashboard      = lazy(() => import('./pages/Dashboard'));
const Galeries       = lazy(() => import('./pages/Galeries'));
const GalerieDetail  = lazy(() => import('./pages/GalerieDetail'));
const PlanAction2026   = lazy(() => import('./pages/PlanAction2026'));
const MentionsLegales    = lazy(() => import('./pages/MentionsLegales'));
const Confidentialite    = lazy(() => import('./pages/Confidentialite'));
const NewsletterConfirm  = lazy(() => import('./pages/NewsletterConfirm'));
const PaiementRetour     = lazy(() => import('./pages/PaiementRetour'));
const Verifier           = lazy(() => import('./pages/Verifier'));
const Sondage            = lazy(() => import('./pages/Sondage'));
const SurveyAge          = lazy(() => import('./pages/SurveyAge'));
const Proxy              = lazy(() => import('./pages/Proxy'));
const AssemblyMember     = lazy(() => import('./pages/AssemblyMember'));
const Boutique           = lazy(() => import('./pages/Boutique'));
const Checkin            = lazy(() => import('./pages/Checkin'));
const Webinaires         = lazy(() => import('./pages/Webinaires'));
const WebinarDesinscrire = lazy(() => import('./pages/WebinarDesinscrire'));

function PageLoader() {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background">
      <div className="w-7 h-7 border-4 border-border border-t-primary rounded-full animate-spin" />
    </div>
  );
}

function PrivateRoute({ children }) {
  const { session } = useLocalAuth();
  const location = useLocation();
  if (!session) {
    return <Navigate to={`/login?redirect=${encodeURIComponent(location.pathname)}`} replace />;
  }
  return children;
}

function AdminRoute({ children }) {
  const { session } = useLocalAuth();
  const location = useLocation();
  if (!session) {
    return <Navigate to={`/login?redirect=${encodeURIComponent(location.pathname)}`} replace />;
  }
  if (session.role !== "admin") {
    return <Navigate to="/" replace />;
  }
  return children;
}

const AuthenticatedApp = () => {
  const location = useLocation();

  // Clé d'animation/remount stable à l'intérieur du dashboard : tous les
  // onglets (/dashboard/<tab>) partagent la même clé, donc changer d'onglet
  // ne remonte pas le Dashboard (pas de re-fetch ni de réabonnement realtime)
  // et ne déclenche pas le fondu de page. Les autres pages gardent leur fondu.
  const pageKey = location.pathname.startsWith('/dashboard')
    ? '/dashboard'
    : location.pathname;

  useEffect(() => {
    if (location.pathname.startsWith('/dashboard')) return;
    const block = (e) => { if (e.target.tagName === 'IMG') e.preventDefault(); };
    document.addEventListener('contextmenu', block);
    document.addEventListener('dragstart', block);
    return () => {
      document.removeEventListener('contextmenu', block);
      document.removeEventListener('dragstart', block);
    };
  }, [location.pathname]);

  const hideNav = location.pathname.startsWith('/dashboard')
    || location.pathname === '/login'
    || location.pathname === '/reset-password'
    || location.pathname === '/verifier'
    || location.pathname.startsWith('/sondage/')
    || location.pathname === '/consultation'
    || location.pathname === '/procuration'
    || location.pathname === '/assemblee'
    || location.pathname.startsWith('/checkin/')
    || location.pathname.startsWith('/webinaires/desinscrire/')
    || location.pathname === '/activites/webinaires';

  return (
    <>
    <PageTitleUpdater />
    <SmoothScroll />
    {/* Bouton « remonter » masqué sur la consultation : il recouvrait le récapitulatif sur mobile */}
    {location.pathname !== '/consultation' && location.pathname !== '/procuration' && location.pathname !== '/assemblee' && <ScrollToTop />}
    <CartSidebar />
    <CheckoutModal />
    {!hideNav && <Navbar />}
    <div style={{ position: "relative" }}>
    <AnimatePresence mode="wait" initial={false}>
    <motion.div
      key={pageKey}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22, ease: "easeInOut" }}
    >
    <Suspense fallback={<PageLoader />}>
    <ErrorBoundary key={pageKey}>
    <Routes location={location}>
      <Route path="/" element={<Home />} />
      <Route path="/boutique" element={<AdminRoute><Boutique /></AdminRoute>} />
      <Route element={<Layout />}>
        <Route path="/association/qui-sommes-nous" element={<QuiSommesNous />} />
        <Route path="/association/credo" element={<Navigate to="/association/qui-sommes-nous" replace />} />
        <Route path="/association/ambition" element={<Navigate to="/association/qui-sommes-nous" replace />} />
        <Route path="/association/equipe" element={<Equipe />} />
        <Route path="/association/sponsors" element={<Sponsors />} />
        <Route path="/activites/evenements" element={<Evenements />} />
        <Route path="/activites/projets" element={<Projets />} />
        <Route path="/activites/projets/:id" element={<ProjetDetail />} />
        <Route path="/activites/programmes" element={<Programmes />} />
        <Route path="/activites/plan-action-2026" element={<PlanAction2026 />} />
        <Route path="/implications/adherents" element={<Navigate to="/annuaire" replace />} />
        <Route path="/implications/adhesion" element={<Adhesion />} />
        <Route path="/implications/benevolat" element={<Benevolat />} />
        <Route path="/implications/charte-benevole" element={<CharteBenevolat />} />
        <Route path="/implications/cotisation" element={<Cotisation />} />
        <Route path="/implications/soutenir" element={<NousSoutenir />} />
        <Route path="/informations/actualites" element={<Actualites />} />
        <Route path="/informations/mediatheque" element={<PrivateRoute><Mediatheque /></PrivateRoute>} />
        <Route path="/informations/documents" element={<PrivateRoute><Documents /></PrivateRoute>} />
        <Route path="/informations/contacts" element={<Contacts />} />
        <Route path="/informations/communiques" element={<Communiques />} />
        <Route path="/actualites/:id" element={<ArticleDetail />} />
        <Route path="/don" element={<Don />} />
        <Route path="/don/merci" element={<MerciDon />} />
        <Route path="/espace-membre" element={<PrivateRoute><EspaceMembre /></PrivateRoute>} />
        <Route path="/blog" element={<Navigate to="/informations/actualites" replace />} />
        <Route path="/annuaire" element={<PrivateRoute><AnnuaireMembres /></PrivateRoute>} />
        <Route path="/ressources" element={<PrivateRoute><Ressources /></PrivateRoute>} />
        <Route path="/opportunites" element={<PrivateRoute><Opportunites /></PrivateRoute>} />
        <Route path="/galeries" element={<Galeries />} />
        <Route path="/galeries/:id" element={<GalerieDetail />} />
        <Route path="/mentions-legales" element={<MentionsLegales />} />
        <Route path="/confidentialite" element={<Confidentialite />} />
        <Route path="/newsletter/confirmer" element={<NewsletterConfirm />} />
        <Route path="/paiement/retour" element={<PaiementRetour />} />
      </Route>
      <Route path="/verifier" element={<Verifier />} />
      <Route path="/sondage/:id" element={<Sondage />} />
      {/* Consultation AGE 2027 : le token est dans le fragment (#), jamais dans le chemin */}
      <Route path="/consultation" element={<SurveyAge />} />
      <Route path="/procuration" element={<Proxy />} />
      {/* Page du membre pour une assemblée : même lien que la procuration (token après #) */}
      <Route path="/assemblee" element={<AssemblyMember />} />
      {/* Lien court d'inscription (doublon client de la redirection vercel.json,
          nécessaire quand le service worker PWA sert l'app depuis le cache) */}
      <Route path="/retrouvailles2026" element={<Navigate to="/sondage/73250433-5249-4b85-908a-5da9e79881b0" replace />} />
      <Route path="/checkin/:id" element={<Checkin />} />
      <Route path="/activites/webinaires" element={<Webinaires />} />
      <Route path="/webinaires/desinscrire/:token" element={<WebinarDesinscrire />} />
      <Route path="/login" element={<Login />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/dashboard" element={<AdminRoute><Dashboard /></AdminRoute>} />
      <Route path="/dashboard/:tab" element={<AdminRoute><Dashboard /></AdminRoute>} />
      <Route path="*" element={<PageNotFound />} />
    </Routes>
    </ErrorBoundary>
    </Suspense>
    </motion.div>
    </AnimatePresence>
    </div>
    </>
  );
};

function App() {
  return (
    <HelmetProvider>
    <MaintenanceGate>
    <LocalAuthProvider>
        <QueryClientProvider client={queryClientInstance}>
          <CartProvider>
          <Router>
            <SplashScreen />
            <AuthenticatedApp />
            <CookieBanner />
          </Router>
          <SonnerToaster richColors position="top-right" />
          </CartProvider>
        </QueryClientProvider>
      </LocalAuthProvider>
    </MaintenanceGate>
    </HelmetProvider>
  );
}

export default App
