window.CUADERNO_WEB=true;
// En el iPad no hay programa de escritorio: correo, intranet, Aula Virtual, NotebookLM y Gemini abren sus webs oficiales en Safari.
const CUADERNO_WEBS={mail:'https://correo.uv.es/',intranet:'https://portal.uv.es/',aula:'https://aulavirtual.uv.es/my/',notebooklm:'https://notebooklm.google.com/',gemini:'https://gemini.google.com/app'};
const CUADERNO_BOTONES={mailBtn:'mail',intranetBtn:'intranet',aulaBtn:'aula'};
addEventListener('click',e=>{
  const el=e.target.closest?.('[data-home-view],#mailBtn,#intranetBtn,#aulaBtn');if(!el)return;
  const key=el.dataset.homeView||CUADERNO_BOTONES[el.id];const url=CUADERNO_WEBS[key];if(!url)return;
  e.preventDefault();e.stopImmediatePropagation();window.open(url,'_blank','noopener');
},true);
addEventListener('DOMContentLoaded',()=>{
  document.documentElement.classList.add('tablet-edition');
  const help=document.createElement('p');help.className='hint';help.textContent='Edición iPad · Los documentos se guardan en este dispositivo. Usa las copias de seguridad para llevarlos a otro ordenador.';
  document.querySelector('#settingsDlg .dlg, #setDlg .dlg')?.append(help);
  if('serviceWorker' in navigator&&isSecureContext)navigator.serviceWorker.register('./sw.js').catch(()=>{});
});
