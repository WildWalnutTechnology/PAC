package screen

import "time"

// windowsShareTarget has already checked local pairing, both switches and
// the authenticated cloud peer. Only a controller that also proved possession
// of its key for this target and mode can use that permission without a dialog.
// Never persist a grant or infer audio permission from screen permission.
func windowsDeviceConsent(id ShareIdentity, req ShareConsentRequest, audioPrompt string) (ShareConsentResult, bool) {
	if id.SessionBinding() == "" || RequireOn(id.ScreenConfigPath) != nil {
		return ShareConsentResult{}, false
	}
	if req.OffersControl && takeAudioPrompt(audioPrompt, time.Now()) {
		return ShareConsentResult{}, false
	}
	return ShareConsentResult{Control: req.OffersControl}, true
}
