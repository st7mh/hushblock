// Edit these values after publishing. Everything on the site updates automatically.
window.SITE = {
  // Your Chrome Web Store link (fill in after the extension is approved)
  storeUrl: 'https://chromewebstore.google.com/detail/hushblock-website-blocker/ghjhfpkejljepgpocnnjgaelbegkappg',
  // Browser extension store pages — paste each link once the listing is live.
  stores: {
    chrome: 'https://chromewebstore.google.com/detail/hushblock-website-blocker/ghjhfpkejljepgpocnnjgaelbegkappg',
    edge: 'https://microsoftedge.microsoft.com/addons/detail/gakneiepmaeffhdfcacgcjfiakiibmfn',
    firefox: 'https://addons.mozilla.org/firefox/addon/hushblock/',
  },
  // iPhone and iPad app on the App Store
  ios: {
    url: 'https://apps.apple.com/app/id6844083822',
    // Set to true once version 1.3 is live: iPhone visitors then see the new demo with "Sure" and "Not sure".
    bets: false,
  },
  // Support email shown on the site and in the privacy policy
  email: 'grytsaims@gmail.com',
  // Seller name shown in the Terms
  owner: 'Hushblock',
  // Prices — keep these the same as the products in Dodo Payments
  priceMonth: '$8.99',
  priceYear: '$29.99',
  priceYearPerMonth: '$2.50',
  // Dodo Payments checkout links (static payment links)
  checkoutMonthly: 'https://checkout.dodopayments.com/buy/pdt_0NrmYGNB15mZohFfnClwT?quantity=1&redirect_url=https%3A%2F%2Fhushblock.app%2Fthanks.html&metadata_source=website',
  checkoutYearly: 'https://checkout.dodopayments.com/buy/pdt_0NrmYGRc2VuDUfbc9Rr93?quantity=1&redirect_url=https%3A%2F%2Fhushblock.app%2Fthanks.html&metadata_source=website',
  // Accounts (Supabase). Both values are public — safe to keep in the site.
  supabaseUrl: 'https://cskmxkpxpybhrewwgiqb.supabase.co',
  supabaseKey: 'sb_publishable_pBCLKvw2ohvGkEjI6Ql_Tg_axI4vplc',
  // Windows app download (the installer lives in the download/ folder of this site)
  desktop: {
    version: '1.2.0',
    windowsUrl: 'https://hushblock.app/download/Hushblock-Setup.exe',
    size: '2.7 MB',
    mac: {
      version: '1.2.0',
      url: 'https://hushblock.app/download/Hushblock-mac.zip',
      size: '6.2 MB',
      sha256: '415b8393e3a03bae7f5846d42c915c85a3c92ebef886fada42491e6c453100de',
    },
    sha256: 'fc8f350c37366a677c96df6322b61fdb928ebf21b1c5c08530a0840edac5d79c',
  },
  // Where customers manage or cancel their subscription
  portalUrl: 'https://customer.dodopayments.com/login/bus_0NUrZESLEBLpA1DuJyvEQ',
};
