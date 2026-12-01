
# eBay Offers Sender RPA

A browser-based automation tool designed to streamline eBay offer-sending workflows. The project uses JavaScript and a Chrome extension interface to support automated marketplace operations.

## Features

- **Offer Automation:** Supports automating eBay offer-sending workflows.
- **Browser Extension Interface:** Provides a popup interface for interacting with the extension.
- **Background Processing:** Uses background scripts to handle extension-level operations.
- **Page Interaction:** Uses content scripts to interact with browser pages.
- **Pricing Logic:** Includes a dedicated pricing module.
- **Metabase Integration:** Includes a separate module for Metabase-related functionality.

## Project Structure

```text
ebay-offers-sender-RPA/
│
├── icons/              # Extension icons
├── manifest.json       # Chrome extension configuration
├── popup.html          # Extension popup interface
├── popup.js            # Popup functionality
├── background.js       # Background processes
├── content.js          # Webpage interaction logic
├── pricing.js          # Pricing-related functionality
├── metabase.js         # Metabase integration
└── README.md           # Project documentation
```

## Installation

Follow these steps to install the extension locally.

1. Clone or download this repository.

   ```bash
   git clone https://github.com/ana-2511/ebay-offers-sender-RPA.git
   ```

2. Extract the downloaded repository if necessary.

3. Open Google Chrome and navigate to:

   ```text
   chrome://extensions/
   ```

4. Enable **Developer mode**.

5. Click **Load unpacked**.

6. Select the downloaded `ebay-offers-sender-RPA` project folder.

7. The extension should now appear in your Chrome extensions list.

## Usage

1. Open Google Chrome.
2. Navigate to the eBay page required for your workflow.
3. Click the eBay Offers Sender RPA extension icon.
4. Use the available popup controls to interact with the extension.
5. Follow the workflow configured in the extension.

**Note:** Actual functionality and required configuration depend on the implementation of the extension scripts.

## Technologies Used

- JavaScript
- HTML
- Chrome Extension APIs
- Manifest-based browser extension architecture

## Development

To modify the extension:

1. Open the project in your preferred code editor.
2. Update the relevant JavaScript or HTML files.
3. Navigate to `chrome://extensions/`.
4. Click the reload icon on the extension card to apply your changes.
5. Test the updated functionality in the browser.

## Troubleshooting

- **Extension not loading:** Check `manifest.json` for configuration errors.
- **Changes not reflecting:** Reload the extension from Chrome's extensions page.
- **Page interaction issues:** Check the browser console for errors in `content.js`.
- **Background errors:** Inspect the extension's service worker or background console.

## Repository

GitHub: https://github.com/ana-2511/ebay-offers-sender-RPA

## License

No license has been specified for this project yet.
