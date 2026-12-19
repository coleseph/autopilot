/** Recorded-style company pages for the outreach tests (T-604 section 12). No network. */

export const SITE_JSONLD = `<!doctype html><html><head><title>About Acme</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
 {"@type":"Organization","name":"Acme"},
 {"@type":"Person","name":"Dana Whitfield","jobTitle":"VP of Engineering","email":"mailto:dana@acme.example"},
 {"@type":"Person","name":"Lee Park","jobTitle":"Technical Recruiter","email":"lee@acme.example"},
 {"@type":"Person","name":"Outsider","jobTitle":"Engineer","email":"mailto:outsider@gmail.example"}
]}</script></head><body><h1>About</h1></body></html>`;

export const SITE_MAILTO = `<!doctype html><html><body>
<footer><a href="mailto:Recruiting@acme.example?subject=Hi">Recruiting</a>
<a href="mailto:careers+eu@acme.example">Careers</a>
<a href="mailto:sales@acme.example">Sales</a></footer>
<ul class="team">
 <li><h3>Priya Nair</h3><p class="title">Engineering Manager</p><a href="mailto:priya@acme.example">Email Priya</a></li>
 <li><h3>Tom Okafor</h3><span class="role">Senior Software Engineer</span><a href="mailto:tom@acme.example">tom</a></li>
</ul>
<a href="mailto:someone@other.example">Partner</a>
</body></html>`;

export const SITE_CARDS = `<!doctype html><html><body>
<div class="team-grid">
 <div class="team-member"><h4>Grace Liu</h4><p class="position">Head of Data</p></div>
 <div class="team-member"><h4>Marcus Bell</h4><p>Recruiter</p></div>
 <div class="team-member"><h4>No Role Here</h4></div>
 <div class="person"><h4>R2-D2 {bot}</h4><p class="role">Droid</p></div>
</div>
<p>Reach Sam at sam [at] acme [dot] example or sam(at)acme.example</p>
<a href="https://www.linkedin.com/in/grace-liu">LinkedIn</a>
<a href="https://github.com/acme">GitHub</a>
</body></html>`;

export const SITE_TEAM_LINKS = `<!doctype html><html><body>
<h1>Team</h1>
<a href="https://www.linkedin.com/company/acme">Acme on LinkedIn</a>
<a href="https://media.licdn.com/x.png">img</a>
<a href="https://github.com/acme">github.com/acme</a>
<a href="https://www.glassdoor.com/acme">Reviews</a>
<ul><li class="member"><h3>Ines Duarte</h3><p class="title">Director of Engineering</p>
 <a href="mailto:ines@acme.example">Contact</a></li></ul>
</body></html>`;

export const MALFORMED =
  '<div><h3>Broken<p class="team-member"><h4>Zed</h4><p>role<a href="mailto:zed@acme.example">';
