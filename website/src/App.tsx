import { Nav } from './components/Nav';
import { Hero } from './components/Hero';
import { AssuranceStrip, Platform } from './components/Platform';
import { ProductTour, HowItWorks } from './components/Product';
import { Compliance } from './components/Compliance';
import { Trust, Contact, Footer } from './components/Closing';

export default function App() {
  // /privacy and /terms are NOT handled here. They are static files
  // (public/privacy.html, public/terms.html) served directly by Vercel,
  // because the crawlers that check a privacy policy URL do not run
  // JavaScript and saw an empty page when these routes rendered them.
  return (
    <div className="min-h-screen bg-ink-950 font-sans text-slate-800 antialiased">
      <Nav />
      <main>
        <Hero />
        <AssuranceStrip />
        <Platform />
        <ProductTour />
        <Compliance />
        <HowItWorks />
        <Trust />
        <Contact />
      </main>
      <Footer />
    </div>
  );
}
