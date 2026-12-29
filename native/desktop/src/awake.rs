//! Un crawl peut durer une heure. Tant qu’il court, macOS ne ralentit pas Sillage quand sa fenêtre est
//! cachée, et le Mac ne s’endort pas de lui-même. L’écran s’éteint comme d’habitude.
use objc2::rc::Retained;
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

pub struct Awake(Retained<ProtocolObject<dyn NSObjectProtocol>>);

impl Awake {
    pub fn new() -> Self {
        let reason = NSString::from_str("Crawl en cours");
        let options = NSActivityOptions::UserInitiated;
        Self(NSProcessInfo::processInfo().beginActivityWithOptions_reason(options, &reason))
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        // Cette activité vient du même appel, et ne se termine qu’ici.
        unsafe { NSProcessInfo::processInfo().endActivity(&self.0) }
    }
}
