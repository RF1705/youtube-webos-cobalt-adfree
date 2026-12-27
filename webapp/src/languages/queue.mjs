// Queue labels are needed in the early preload. Keep them separate so that
// the complete GREEN settings dictionary is not duplicated in both bundles.
import { resolveSupportedLanguage } from './resolve-language.mjs';

const keys = ["queue", "add", "remove", "clear", "play", "more", "added", "duplicate", "full", "failed", "removed", "cleared"];
const labels = {
  "en": ["Queue", "Add to queue", "Remove from queue", "Clear queue", "Play", "More options", "Added to queue", "Already playing or queued", "Queue is full", "Could not play queued video", "Removed from queue", "Queue cleared"],
  "de": ["Warteschlange", "Zur Warteschlange hinzufügen", "Aus Warteschlange entfernen", "Warteschlange leeren", "Abspielen", "Weitere Optionen", "Zur Warteschlange hinzugefügt", "Läuft bereits oder ist in der Warteschlange", "Warteschlange ist voll", "Video konnte nicht abgespielt werden", "Aus Warteschlange entfernt", "Warteschlange geleert"],
  "bg": ["Опашка", "Добавяне в опашката", "Премахване от опашката", "Изчистване на опашката", "Пускане", "Още опции", "Добавено в опашката", "Вече се възпроизвежда или е в опашката", "Опашката е пълна", "Видеото не можа да се възпроизведе", "Премахнато от опашката", "Опашката е изчистена"],
  "cs": ["Fronta", "Přidat do fronty", "Odebrat z fronty", "Vymazat frontu", "Přehrát", "Další možnosti", "Přidáno do fronty", "Již se přehrává nebo je ve frontě", "Fronta je plná", "Video nelze přehrát", "Odebráno z fronty", "Fronta vymazána"],
  "da": ["Kø", "Føj til kø", "Fjern fra kø", "Ryd kø", "Afspil", "Flere muligheder", "Føjet til kø", "Afspilles allerede eller er i kø", "Køen er fuld", "Videoen kunne ikke afspilles", "Fjernet fra kø", "Køen er ryddet"],
  "el": ["Ουρά", "Προσθήκη στην ουρά", "Αφαίρεση από την ουρά", "Εκκαθάριση ουράς", "Αναπαραγωγή", "Περισσότερες επιλογές", "Προστέθηκε στην ουρά", "Παίζει ήδη ή βρίσκεται στην ουρά", "Η ουρά είναι πλήρης", "Αδυναμία αναπαραγωγής βίντεο", "Αφαιρέθηκε από την ουρά", "Η ουρά εκκαθαρίστηκε"],
  "es": ["Cola", "Añadir a la cola", "Quitar de la cola", "Vaciar cola", "Reproducir", "Más opciones", "Añadido a la cola", "Ya se está reproduciendo o está en cola", "La cola está llena", "No se pudo reproducir el vídeo", "Quitado de la cola", "Cola vaciada"],
  "fi": ["Jono", "Lisää jonoon", "Poista jonosta", "Tyhjennä jono", "Toista", "Lisää vaihtoehtoja", "Lisätty jonoon", "Jo toistossa tai jonossa", "Jono on täynnä", "Videota ei voitu toistaa", "Poistettu jonosta", "Jono tyhjennetty"],
  "fr": ["File d’attente", "Ajouter à la file d’attente", "Retirer de la file d’attente", "Vider la file d’attente", "Lire", "Plus d’options", "Ajouté à la file d’attente", "Déjà en lecture ou dans la file", "La file est pleine", "Impossible de lire la vidéo", "Retiré de la file d’attente", "File d’attente vidée"],
  "hr": ["Red čekanja", "Dodaj u red čekanja", "Ukloni iz reda čekanja", "Očisti red čekanja", "Reproduciraj", "Više opcija", "Dodano u red čekanja", "Već se reproducira ili je u redu", "Red čekanja je pun", "Video se ne može reproducirati", "Uklonjeno iz reda čekanja", "Red čekanja je očišćen"],
  "hu": ["Lejátszási sor", "Hozzáadás a sorhoz", "Eltávolítás a sorból", "Sor törlése", "Lejátszás", "További lehetőségek", "Hozzáadva a sorhoz", "Már lejátszás alatt vagy a sorban", "A sor megtelt", "A videó nem játszható le", "Eltávolítva a sorból", "A sor törölve"],
  "id": ["Antrean", "Tambahkan ke antrean", "Hapus dari antrean", "Kosongkan antrean", "Putar", "Opsi lainnya", "Ditambahkan ke antrean", "Sedang diputar atau sudah dalam antrean", "Antrean penuh", "Video tidak dapat diputar", "Dihapus dari antrean", "Antrean dikosongkan"],
  "it": ["Coda", "Aggiungi alla coda", "Rimuovi dalla coda", "Svuota coda", "Riproduci", "Altre opzioni", "Aggiunto alla coda", "Già in riproduzione o in coda", "La coda è piena", "Impossibile riprodurre il video", "Rimosso dalla coda", "Coda svuotata"],
  "ja": ["キュー", "キューに追加", "キューから削除", "キューをクリア", "再生", "その他のオプション", "キューに追加しました", "再生中またはキューに追加済みです", "キューがいっぱいです", "動画を再生できませんでした", "キューから削除しました", "キューをクリアしました"],
  "ko": ["재생 대기열", "대기열에 추가", "대기열에서 삭제", "대기열 비우기", "재생", "추가 옵션", "대기열에 추가됨", "이미 재생 중이거나 대기열에 있음", "대기열이 가득 찼습니다", "동영상을 재생할 수 없습니다", "대기열에서 삭제됨", "대기열을 비웠습니다"],
  "nb": ["Kø", "Legg til i kø", "Fjern fra kø", "Tøm kø", "Spill av", "Flere alternativer", "Lagt til i kø", "Spilles allerede av eller er i kø", "Køen er full", "Kunne ikke spille av videoen", "Fjernet fra kø", "Køen er tømt"],
  "nl": ["Wachtrij", "Toevoegen aan wachtrij", "Verwijderen uit wachtrij", "Wachtrij wissen", "Afspelen", "Meer opties", "Toegevoegd aan wachtrij", "Wordt al afgespeeld of staat in de wachtrij", "Wachtrij is vol", "Video kon niet worden afgespeeld", "Verwijderd uit wachtrij", "Wachtrij gewist"],
  "pl": ["Kolejka", "Dodaj do kolejki", "Usuń z kolejki", "Wyczyść kolejkę", "Odtwórz", "Więcej opcji", "Dodano do kolejki", "Już odtwarzane lub w kolejce", "Kolejka jest pełna", "Nie można odtworzyć filmu", "Usunięto z kolejki", "Kolejka wyczyszczona"],
  "pt": ["Fila", "Adicionar à fila", "Remover da fila", "Limpar fila", "Reproduzir", "Mais opções", "Adicionado à fila", "Já em reprodução ou na fila", "A fila está cheia", "Não foi possível reproduzir o vídeo", "Removido da fila", "Fila limpa"],
  "pt-br": ["Fila", "Adicionar à fila", "Remover da fila", "Limpar fila", "Reproduzir", "Mais opções", "Adicionado à fila", "Já está em reprodução ou na fila", "A fila está cheia", "Não foi possível reproduzir o vídeo", "Removido da fila", "Fila limpa"],
  "ro": ["Coadă", "Adaugă la coadă", "Elimină din coadă", "Golește coada", "Redă", "Mai multe opțiuni", "Adăugat la coadă", "Deja în redare sau în coadă", "Coada este plină", "Videoclipul nu a putut fi redat", "Eliminat din coadă", "Coada a fost golită"],
  "ru": ["Очередь", "Добавить в очередь", "Удалить из очереди", "Очистить очередь", "Воспроизвести", "Другие параметры", "Добавлено в очередь", "Уже воспроизводится или в очереди", "Очередь заполнена", "Не удалось воспроизвести видео", "Удалено из очереди", "Очередь очищена"],
  "sk": ["Poradie prehrávania", "Pridať do poradia", "Odstrániť z poradia", "Vymazať poradie", "Prehrať", "Ďalšie možnosti", "Pridané do poradia", "Už sa prehráva alebo je v poradí", "Poradie je plné", "Video sa nepodarilo prehrať", "Odstránené z poradia", "Poradie vymazané"],
  "sr": ["Red čekanja", "Dodaj u red čekanja", "Ukloni iz reda čekanja", "Obriši red čekanja", "Reprodukuj", "Više opcija", "Dodato u red čekanja", "Već se reprodukuje ili je u redu", "Red čekanja je pun", "Video nije moguće reprodukovati", "Uklonjeno iz reda čekanja", "Red čekanja je obrisan"],
  "sv": ["Kö", "Lägg till i kö", "Ta bort från kö", "Rensa kö", "Spela upp", "Fler alternativ", "Tillagd i kö", "Spelas redan upp eller finns i kön", "Kön är full", "Videon kunde inte spelas upp", "Borttagen från kö", "Kön har rensats"],
  "tr": ["Sıra", "Sıraya ekle", "Sıradan kaldır", "Sırayı temizle", "Oynat", "Diğer seçenekler", "Sıraya eklendi", "Zaten oynatılıyor veya sırada", "Sıra dolu", "Video oynatılamadı", "Sıradan kaldırıldı", "Sıra temizlendi"],
  "uk": ["Черга", "Додати до черги", "Видалити з черги", "Очистити чергу", "Відтворити", "Інші параметри", "Додано до черги", "Вже відтворюється або в черзі", "Черга заповнена", "Не вдалося відтворити відео", "Видалено з черги", "Чергу очищено"],
  "vi": ["Hàng đợi", "Thêm vào hàng đợi", "Xóa khỏi hàng đợi", "Xóa hàng đợi", "Phát", "Tùy chọn khác", "Đã thêm vào hàng đợi", "Đang phát hoặc đã có trong hàng đợi", "Hàng đợi đã đầy", "Không thể phát video", "Đã xóa khỏi hàng đợi", "Đã xóa hàng đợi"],
};
export const queueLanguages = Object.keys(labels);

export function queueText(key, browserLanguages = navigator.languages?.length ? navigator.languages : [navigator.language]) {
  const locale = resolveSupportedLanguage(browserLanguages, queueLanguages);
  const index = keys.indexOf(key);
  return labels[locale]?.[index] || labels.en[index] || key;
}
