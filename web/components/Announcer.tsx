// The announcer is now the Wire (D59): one aria-live list, newest on top.
// announce() and recognise() keep their names so every caller still works.
export { ANNOUNCER_ID, announce, recognise, Wire as Announcer, type Tone } from './Wire';
