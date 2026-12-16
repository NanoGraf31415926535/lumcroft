-- Reader talk with no posts is not an answer to keep.
--
-- An empty `none` answer was cached for seven days, so one failed or empty
-- lookup hid real posts for every later visitor. Delete those rows so the next
-- visit asks again. The Worker no longer writes an empty answer, and it treats
-- any empty row as a miss.

delete from reader_talk
where source = 'none'
   or jsonb_typeof(posts) <> 'array'
   or jsonb_array_length(posts) = 0;
