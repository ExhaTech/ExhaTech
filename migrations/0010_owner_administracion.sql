-- Fusiona la cuenta admin en yurguen_hernandez.
-- Administración queda fija solo para ese usuario.

ALTER TABLE users ADD COLUMN module_administracion INTEGER NOT NULL DEFAULT 0;

UPDATE users SET role = 'user';

-- Si el dueño no existe, la cuenta admin pasa a ser yurguen_hernandez.
UPDATE users
SET
  username = 'yurguen_hernandez',
  display_name = CASE
    WHEN display_name IS NULL OR display_name = '' OR display_name = 'Admin' THEN 'Yurguen'
    ELSE display_name
  END
WHERE username = 'admin'
  AND NOT EXISTS (
    SELECT 1 FROM users AS owner WHERE owner.username = 'yurguen_hernandez'
  );

DELETE FROM sessions
WHERE user_id IN (SELECT id FROM users WHERE username = 'admin');

DELETE FROM users WHERE username = 'admin';

UPDATE users
SET module_administracion = CASE
  WHEN username = 'yurguen_hernandez' THEN 1
  ELSE 0
END;
