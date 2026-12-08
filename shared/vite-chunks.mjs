// Vite build setting used by every app's vite.config.js (read by Node at build time, not copied into the apps).
// Libraries go in their own files, apart from the app's code. After a deploy the browser keeps React and Supabase
// cached (their file names only change when the library version changes) and downloads only the app's own code,
// which is a small part of the total. The files also download in parallel.
export const chunks = {
  rolldownOptions: {
    output: {
      codeSplitting: {
        groups: [
          { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/ },
          { name: 'supabase', test: /node_modules[\\/]@supabase[\\/]/ },
          { name: 'vendor', test: /node_modules[\\/]/ },
        ],
      },
    },
  },
};
