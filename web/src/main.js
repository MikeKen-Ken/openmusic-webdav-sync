import './style.css';

const fab = document.querySelector('.fab');
if (fab) {
  fab.addEventListener('click', () => {
    fab.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(0.96)' }, { transform: 'scale(1)' }],
      { duration: 180, easing: 'ease-out' },
    );
  });
}
