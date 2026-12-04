using System.Text.RegularExpressions;

namespace AbxDock;

/// <summary>
/// Apps announce their own housekeeping as notifications ("Checking for new messages", "Syncing new emails"). Nobody
/// needs those in the notch. Only a notice that is nothing but such a phrase counts: a message from a person that happens
/// to say the same words arrives under their name, and is shown.
/// </summary>
public static class Chatter
{
    static readonly Regex Busywork = new(
        @"^\W*(?:(?:whatsapp|gmail|outlook|mail)(?: business)?\s+(?:is\s+)?)?(?:"
        + @"(?:checking|looking)\s+for\s+(?:new\s+)?(?:messages|e-?mails?|mail)"
        + @"|(?:syncing|fetching|getting|retrieving|downloading|checking)\s+(?:your\s+)?(?:new\s+)?(?:messages|e-?mails?|mail)"
        + @"|you\s+(?:may|might)\s+have\s+new\s+messages"
        + @")\W*$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    public static bool Is(string app, string title, string text)
    {
        app = (app ?? "").Trim(); title = (title ?? "").Trim(); text = (text ?? "").Trim();
        // the heading of such a notice is the app's own name, the account's address, or nothing
        bool Own(string s) => s.Length == 0 || s.Contains('@') || s.Equals(app, System.StringComparison.OrdinalIgnoreCase) || Busywork.IsMatch(s);
        if (Busywork.IsMatch(text)) return Own(title);
        return Busywork.IsMatch(title) && Own(text);
    }
}
